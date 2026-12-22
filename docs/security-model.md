# Security model

What Bulbboard defends, and against whom. How to report a problem is in [SECURITY.md](../SECURITY.md);
the short version of this page is in the README under [Security](../README.md#security) and
[What sessions may do](cli.md#what-sessions-may-do).

Bulbboard listens on 127.0.0.1 only, every request needs the token, page-only actions are refused to
sessions, and sessions can only propose what reaches every other session (guardrails). It is not a sandbox
against a program that already runs as you.

## Where the lines are

**Other sites in your browser** cannot use Bulbboard. They do not have the token, a request with
another site's `Origin` or another `Host` is refused, and a terminal socket needs this server's Origin.
Bulbboard binds to 127.0.0.1 only and answers only when `Host` is `127.0.0.1:<port>` or
`localhost:<port>`, so a page that rebinds its own name to 127.0.0.1 (DNS rebinding) gets no answer. Every
`/api` request needs `Authorization: Bearer <token>`, which the server compares in constant time. Two
paths take no token: `/api/hello` answers only a proof that the server holds the token (below), and
`/api/version` only the version and commit it runs. A terminal WebSocket needs the same Host, this
server's Origin, and the token as the subprotocol `t.<token>`, since a page cannot set a header on a
WebSocket.

**Other accounts on this Mac** cannot read the token from Bulbboard's files or from `ps`:

- It lives in `~/.config/bulbboard/token`, mode 600. On every start Bulbboard sets that folder
  back to 700, and the token and the logs (`server.log`, `app-server.log`) to 600, where they are
  yours; the Mac app creates its folder and log so in the first place. (The login item gets no umask
  077: every `claude` session and terminal it starts would inherit it and write your repos' files 600.)
- The link with the token is printed only to a terminal. Without one, as in those logs, Bulbboard
  prints that `bulbboard url` prints it.
- It never appears in a process's arguments, which `ps` shows to every account. The page is opened
  through `open.html`, a redirect page beside the token file and just as private: `/usr/bin/open` gets
  only that file's path, with `-a` the app that opens http links (asked of LaunchServices first, which
  holds no token either). `open.html` holds a link, so it does not stay: the redirect carries a mark
  (`?open=<random>`), the server removes the file when the page loads with that mark, and anything older
  than five minutes (a browser that never came up) is swept every half minute and on start.
- One argument is yours, not Bulbboard's: the background `npm outdated` gets your own npm proxy as `--proxy` /
  `--https-proxy`, so a proxy URL with a password shows in `ps` for the seconds a check runs. The environment
  would be worse: a scanned repo's `.npmrc` can read any `npm_config_*` variable with `${…}` and send it to a host
  of its choice.
- A link that leaked (a screenshot, a shared terminal, a copied line) is cut off with
  `bulbboard token rotate`: a new token is written atomically (same mode and folder), the running
  server switches to it at once without a restart, every earlier link and token is refused, and
  `open.html` goes too. Terminal sockets are checked for the token only when they open, so the rotation
  also closes every open terminal socket (code 4401, dropped a second later if the other side does not
  answer the close) and nothing a closing socket sends reaches its terminal: a link that leaked keeps no
  terminal it had opened. Module tickets the old token got (`/api/modules/<id>/code`) are void too.
  The CLI and the Mac app read the token file, so they follow by themselves
  (the app also loads its window again); a page that is open cannot, since it holds the old token only
  in memory and the server now proves another one, so it says its link is out of date until you open it
  from the new link (`bulbboard open`). A session that uses the CLI as it is cannot rotate it, so it
  cannot lock the page out by mistake: the server refuses a rotation that carries a session id, and the
  CLI refuses one inside a session (`CLAUDE_CODE_SESSION_ID`), also when no Bulbboard runs. Like every
  check by session id (below), that does not stop a program that leaves the id out or writes the token
  file itself; the worst it can do is sign the page out until you open it from the new link.
- The page rotates too (Settings › Help › Rotate the token), through the same server code as the CLI
  (`POST /api/token/rotate`). The rule that holds: **a leaked page link never obtains the new token.**
  Whoever holds a page link holds the token, so it can ask for a rotation like the page can; what it
  cannot do is learn the token that comes after. The rotation's answer is `{ ok: true }` and nothing
  else; the new token goes only to the token file (mode 600), which the CLI and the Mac app read, and a
  page gets it only from a new link (`bulbboard open`, or the Mac app, which notices the file changed
  within its 12-second poll and loads its window again). So the worst a leaked link can do with this is
  rotate once and lock itself out with everyone else; the page that rotated says the token was rotated
  and how to open it again, and sends nothing with the old token after.
- A rotation takes two requests: `POST /api/token/rotate/ticket` gives a confirmation ticket (32 random
  bytes, valid two minutes, used up by its first try, only the newest holds), and
  `POST /api/token/rotate` with `{ "ticket": … }` rotates. Both need the token and are refused from a
  session. The page asks for the ticket when it shows its confirmation (in the page: no browser dialog)
  and sends it with Rotate now; the CLI asks for it right before it rotates. The ticket is a
  confirmation, not a lock: it keeps a rotation from happening by accident and keeps one recorded
  request, sent again, from rotating. It does not stop whoever holds the token: anything with the token
  gets a ticket with one more request, with or without an Origin, and a session that leaves out its
  session id is not told apart from the CLI. Requests from other sites are kept out as every `/api`
  call is: they do not have the token, and a request with another site's `Origin` is refused. Unlike
  the page-only actions, the rotation takes no Origin check, since the CLI rotates too.
- After a rotation, another one is refused for **5 minutes** (429 with `Retry-After`), from the page and
  the CLI alike, since the server cannot tell them apart. That keeps whoever keeps getting hold of each
  new link (a screen that is shared, a history that syncs) from keeping you locked out in a loop: a link
  you open stays good for at least that long. The limit is in the server's memory. The way past it is a
  terminal, which a leaked link does not give: `bulbboard stop`, then `bulbboard token rotate`, which
  replaces the file while nothing runs; the next start uses it. That is also the way out when the new
  link leaks right after a rotation: the limit holds back your second rotation as it would anyone's,
  because the server cannot tell the CLI from another holder of the token.
- Notification text (session names, folders) is not in `osascript`'s arguments either: it goes in the
  process's environment, which macOS shows only to its own account, and a fixed script reads it. On
  Linux `notify-send` takes text only as arguments, which every account reads with `ps`, so it gets
  text without names or folders ("Calling: a session is waiting for you", "A session finished", the pause
  notice, or a fixed line); which session and where is on the page.
- With the Bulbboard Mac app running, a notification is not sent through `osascript` (which macOS attributes
  to Script Editor, so a click on it opens Script Editor) but handed to the app over a Unix socket,
  `app.sock` in the data folder, which the app makes with mode 0600 and which checks that the peer is your
  account (nothing listens on the network). A request is one line of JSON of one shape, `{"v":1,"title",
  "message","path"}`: other keys, another version, text over 300 characters, or a `path` that is not one of
  the page's own (`/`, `/?app=open:<background id>`, `/?app=orchestrator`, `/?app=inbox`: never a URL) is
  refused, and the app only ever opens its own page on that view. A process of your own account could post
  a notification this way, as it could with `osascript`; it cannot make the app open anything else. The
  app answers `ok` or `no` and the server falls back to `osascript` on `no`, on no answer, or when no app
  listens. The one other request is `{"v":2,"ask":"notifications"}`: it posts nothing, never asks macOS for
  the permission, and is answered `ok`, `no denied` or `no undecided` (Health's tile for denied notifications).

The token goes to whatever answers on the port, and the port is free for any account while Bulbboard
is not running: a program of another account can take it before Bulbboard starts, or the moment it
stops. So every sender first makes sure Bulbboard is there:

- `npm start` (finding the port taken), the Mac app and every `bulbboard` command check with `lsof`
  that the listener on 127.0.0.1 runs as you. On Linux without `lsof`: the sockets on 127.0.0.1 at the
  port from `ss -ltne`, else from `/proc/net/tcp`, each with its owner's uid and inode, and one rule
  for both: a socket is yours when every process you can see holding it (`/proc/<pid>/fd`, readable
  for your own processes only) runs as you, or, held by none you can see, when the kernel names you
  its owner; one made by you but handed to another account's process is not. Every socket there must
  be yours. When neither can tell, the `/api/hello` proof below (`src/platform/listenerOwner.ts`). A command checks once (one `lsof`, 50-100 ms);
  `bulbboard wait`, which can run for many minutes, again before each round. A `BULBBOARD_URL`
  you set yourself is taken as it is, unchecked.
- The Mac app's menu bar lamp asks every 12 seconds, too often for `lsof` each time. Before each
  `GET /api/menubar` it makes the page's check below: a fresh nonce to `/api/hello`, the same HMAC
  computed with CryptoKit, and the token only on a match. Stop everything signals a server only after
  that check, or when launchd names the listener's pid as the login item.
- The page, in a browser or the Mac app, cannot run `lsof`. Before every request and terminal socket
  that carries the token, it sends a fresh random nonce to `/api/hello`, which answers
  HMAC-SHA256(token, `bulbboard-hello:<port>:<nonce>`), computes the same with WebCrypto, and sends
  the token only on a match (`public/handshake.js`). A program without the token cannot make the
  answer, and the port in it keeps a program from passing on the answer of a Bulbboard on another
  port. A page left open after Bulbboard stops goes on asking, without the token, and carries on
  once Bulbboard is back. When something answers without the proof, the page cannot tell another
  program from a Bulbboard with another token, so it names both: a program on the port, or a link
  that is out of date. One case it names on its own: a Bulbboard older than the page, which comes
  from disk while the server runs the code it started with. The page asks `/api/version` (no token)
  which build the server runs and compares it with the build the server wrote into the page; a page
  with none was sent by a Bulbboard from before builds were told. A program on the port can claim
  any build there, so the answer changes only what the page says, never whether the token goes out.
- Every request, terminal socket and reload that carries the token goes through one gate
  (`tokenGate` in `public/handshake.js`), which holds the page to more than a match:
  - A proof clears the token for one second after its question left (`PROOF_FRESH_MS`), on the wall
    clock and the monotonic clock both, so a Mac that slept counts. A page under load can get to an
    answer later than that; it asks again then. So the page hands a request to the browser at most a
    second after the question of the proof that cleared it; what the browser does with the request
    after that is below.
  - After a request that failed (the connection, or an abort), got a refused token (401, 403) or an
    answer that is no JSON, no proof asked before it counts: the token waits for an `/api/hello` that
    left after the failure. An ordinary error from a server that just proved itself (400, 404, 409, 503
    and the like) does not void it: it says the request was wrong, not that the server is another
    program, and voiding the proof for it would only stall the requests alongside.
  - When a poll fails, the reads still on their way with the token are aborted, and a terminal socket
    still opening is closed. A write (any action that is not one of the reads the page lists) is not:
    Bulbboard may already have done its work, so the page waits for its answer, and when the
    connection fails it says it does not know how the action ended ("the action may or may not have
    run: check before you try it again"). The next write still waits for a fresh proof.
  - A read the page starts as it draws (a waiting session's screen, a finding's evidence, a review's
    report, the setup guide's lists) starts only while the server proved itself in the last six
    seconds, as every poll does; otherwise it waits for the next poll, which proves the server first.
- The page does that only at `http://127.0.0.1:<port>`, the address every link Bulbboard prints or
  opens uses. At `localhost` the browser may reach a program on `::1` that hands the nonce on to the
  real Bulbboard on 127.0.0.1 and its answer back; there the page sends no token and says to open the
  127.0.0.1 link.

**The page keeps the token only in memory.** The proof covers the page's requests, not the page
itself: a reload loads `index.html` and its scripts from whatever answers on the port, and a page
another program serves there runs in Bulbboard's origin (`http://127.0.0.1:<port>`), where it could
read anything that origin keeps: sessionStorage, localStorage, cookies, IndexedDB. So the page keeps
the token in none of them, only in the tab's memory, and deletes the `bulbboard-token` entry older
versions left in sessionStorage. A reload in a browser therefore starts without a token: the page asks
nothing and shows *Open Bulbboard again*, with the ways back (`bulbboard open`, the link
`npm start` printed, View, Reload in the Mac app). Two reloads keep you signed in, each after a check:

- in the Mac app, View, Reload, any reload the page asks of it, and a new load after the page's
  process ended (it crashed, or macOS reclaimed it; at most three times a minute, then it says so and
  waits for View, Reload) each load a fresh link with the token from the token file, after the same
  `lsof` check as at the app's start;
- the page's own reload after an update first has the new server prove it holds the token, then puts
  the token in the address and reloads; without the proof it does not reload and says why.

Versions before this one kept the token in sessionStorage. A tab opened in such a version keeps it
there until the new page loads in it, which then deletes it; until that tab reloads, a reload while
another program holds the port would give that program the token. That window is there once, at the
first update to this version: close Bulbboard's old tabs before you update, or reload them while
Bulbboard runs.

What is left is the moment between a check and what it clears: at most a second from the question to
the request handed to the browser, plus however long the browser takes to put it on the wire, which
nothing in the page bounds (a write is not aborted, and a browser under load can hold a request).
If
Bulbboard stops in that moment, or while a request it cleared is on its way, and another program
takes the port at once, that program gets the token: a browser sends a request again on a new
connection when the one it used closed under it, before the page can stop it. A link with the token that you open yourself (copied from a terminal) goes to whatever answers at
that moment; `bulbboard open` checks the port first. Only a page that never sends the token (each
request signed with it instead) would close the first gap.

Root can read everything; Bulbboard does not try to stop root.

**Sessions, and every other program that runs as you,** can read the token file like any file of yours,
and the `bulbboard` CLI needs it. Page-only actions (remove a session, change settings, open a
terminal, approve a guardrail, delete an agent or skill and the others marked in the README; `test/actions.test.ts` pins the list)
are told apart by the browser's `Origin` header, which has to be exactly this server's. That stops a
session that uses the CLI, whether it cooperates or follows text injected into it. A header alone does not
stop a program that sends the request itself with the token and that header (`Sec-Fetch-Site` is a header
too, and a second secret for the page would sit in a file or a link the same program can read), so two more
layers hold, both set up by Bulbboard itself, with no step and no confirmation for you (you set it up
once and forget it):

### Only you: the layers, and what is left

1. **The server asks where the sender runs** (`src/personOnly.ts`, `fromSession` in `src/sessionProof.ts`,
   `lookUpTrees` in `src/platform/peerProcess.ts`). Every person-only route is refused when the process that
   sent the request runs inside any live Claude Code session, whatever session it names or none: every
   page-only action, the terminal socket (the orchestrator's too), a module's ticket and its relay, and both
   steps of a token rotation. Every other action that carries the page's Origin is asked the same: what the
   page's word decides there (a guardrail active at once, a decision confirmed by you, text sent to a session
   unmarked, a start past the usage pause) is yours only from outside every session, so from inside one the
   action runs as that session's own CLI call, with its rights and no more, and is counted on Health's tile
   for a session that tried to act as you, which says that it ran so. The sender is found among every process of your account (macOS: `ps` and one
   `lsof` over the sockets to the server's port, then one `ps` for the command lines of the senders and their
   parents only, never every process's; Linux: `/proc`), and its parents are walked up to see whether
   a session's claude process (the `pid` `claude agents --json` gives) is among them. Beside the list, every
   check also looks at the names of the sender's parents: a Claude Code process among them (the `claude`
   binary by any path, `claude bg-pty-host` and its kin, the Claude desktop app, or node running the
   `@anthropic-ai/claude-code` package) counts as a session. So a session started since the list was read is
   caught, and so is every session while the list cannot be read (claude broken or updating itself); the page
   never waits for a read of it. The list is read again first only when the read it came from began more than
   15 seconds ago (three rounds of the 5-second poll); a read that already runs is joined, not followed by
   another. It fails closed: a sender that cannot be found, parents whose names cannot be read, or a check that does not finish in 10 seconds,
   refuses the request (409, "try again in a moment"; a terminal socket gets 503 and the page opens it again). The page
   (Safari's, the Mac app's or another browser's network process) and the CLI in a plain terminal run under
   no session and pass. The server itself always starts outside every session: from the LaunchAgent (or the
   systemd unit), from the Mac app, or from `npm start` in a plain terminal; a worker cannot start or restart
   it (`launchctl`, `open -a`, `nohup` and the rest are refused to it, below). An answer is kept per
   connection and consulted first: from inside a session for the life of the connection, outside for a
   minute while the session list stays the same. Each refusal is a line in the server log, `[person-only]`,
   with the route and the sending process's name and pid, never the token or the body, at most one line a
   second with a count of the ones left out (the name comes from the process list the check read, the program alone and never its arguments); the
   refusals from inside a session are one tile on Health ("A session tried to act as you", docs/health.md),
   their count and the last one kept in the data folder's `person-only.json`, so a restart keeps the tile.
   WSL was not tried: there the page is the Windows browser, and whether its connection has a Linux process
   the check can find is not known; if none is found, the page's person-only actions are refused there.
2. **A worker cannot leave its session or change Bulbboard's files** (`src/outwardCommand.ts`,
   `src/workerSettings.ts`; [What leaves the machine from a worker](#what-leaves-the-machine-from-a-worker)). Its
   shell hook refuses, back to the worker and without asking you, a command that starts a program outside the
   session or keeps one running after the command (`nohup`, `setsid`, `disown`, a job sent to the background
   with `&` unless a plain `wait` in the same shell follows, `coproc`, `launchctl` other than reading, `at`,
   `crontab` other than `-l`, `tmux` and `screen` other than listing, `systemd-run`, `systemctl` other than
   reading, `osascript` that runs a shell command, types into or starts an app or runs a script file, `open -a`,
   `open -b`, `open` of an app, a `.command` or another runnable file or a link that is not http, https, mailto
   or file, `pm2` and their kin, `claude --bg` or `claude agents start` (a new session runs under Claude Code's
   own service), `ssh`, `autossh` or `mosh` to this machine (localhost, 127.0.0.1, ::1, its own host name), and an interpreter's inline code, `node -e` or `python3 -c`, that starts a
   detached process: `detached: true`, `start_new_session`, `setsid`, a fork into a daemon), and a command that
   writes Bulbboard's own files, or makes a link into them (`ln`, `cp -s` or `-l`, `rsync --link-dest`, which a later write could go through;
   a path is followed link by link, `..` included, as the system walks it): its data folder (settings,
   guardrails, token, `runtime.json`, and on a Mac the `Bulbboard` script the login item runs), `~/Library/LaunchAgents` and the systemd and autostart folders, the
   shell files a shell outside every session reads (the login-shell files the LaunchAgent's `zsh -lc` reads, and
   `.zshrc` and `.bashrc`, which your next terminal reads), `~/Applications/Bulbboard.app`, the install the
   hook runs from (but its `.claude/worktrees`, where workers on Bulbboard itself work), and Claude Code's
   configuration ([Branches and Claude Code's configuration](#branches-and-claude-codes-configuration)), by a redirect, `tee`,
   `cp`, `mv`, `rm`, `ln`, `sed -i`, `dd of=`, `curl -o`, `tar -C`, `find -delete` and the others, a global
   `npm` install or link, or `brew` on Bulbboard. A hook on Edit and Write (`anchor --protect`) refuses their
   writes there the same way; it refuses when it cannot run. A worker that runs when you update gets that hook
   only when it is next resumed or restarted: an update restarts no worker by itself. A job sent to the
   background with `&` is refused only in the forms above; that scope was chosen on purpose, so that a test
   run with `&` and `wait` keeps working.
3. **Bulbboard's own git reads run nothing a repo names** (`src/gitSafe.ts`). Every git command the server
   runs in a repo or worktree folder, which a worker can write to, runs with the keys that start a program
   switched off for that command alone: `core.fsmonitor`, `core.hooksPath` (to `/dev/null`), `core.sshCommand`,
   `core.gitProxy`, `core.askPass`, the editor, the pager, the diff and merge tools, `credential.helper`
   (the update's fetch gets back the helpers of your global and system config, never the repo's), the gpg
   programs, `protocol.ext`, `uploadpack.packObjectsHook`, and the clean, smudge and process command of every
   filter the repo names. A diff runs with `--no-ext-diff --no-textconv` (an empty `diff.external` would make
   git fail). Not covered: `~/.ssh/config`, which is yours and not a repo's; the git commands a worker runs
   itself, `bulbboard sync-main` included, which run inside its session as it would run them anyway.

**What is left.** A program started outside every session, or one that rewrites Bulbboard's files before the
guard sees it, can still act as you: it holds the token and the Origin, and the server sees a sender under no
session. The guard reads shell commands and the inline code given to an interpreter, by a list of the programs
and calls it knows, not what a program does once it runs, so a worker can still: write a program file (or
inline code in words the guard does not know) that writes those files or starts a detached process itself; ask a
program that already runs outside the session to do it (a container engine such as Docker, whose processes
belong to its own daemon and reach this Mac's loopback through `host.docker.internal`: workers keep `docker`
for real work, so it is not refused; `ssh` to another host that connects back, or to this Mac by an address
the guard does not know as its own; a browser it drives through an extension or computer use, whose page then
sends the person's requests); a session not yet in the list whose processes carry no Claude Code name (one
started through a renamed binary), or every such session while the list cannot be read; write through a path only known when
the command runs (`> "$OUT"`) or a link made earlier; or change files through a program that writes paths of
its own (`npm install` into a `node_modules` linked to the install, `git checkout` in the install's own
checkout). Root is not stopped. Neither is anything you start yourself. These are the limits of a guard that
asks you nothing; a confirmation on each action (a passkey or Touch ID) would close the first gap and was
left out on purpose, so that Bulbboard keeps asking you nothing routine. Within them, a worker steered by text injected into it can no longer take a
person-only action with `curl`, the token and the Origin.

The session id the CLI sends (`X-Bulbboard-Session`, its `CLAUDE_CODE_SESSION_ID`) is different: it is
not taken at its word. A request that names a session counts as that session's only when the process
that sent it is that session's claude process or runs under it (`src/sessionProof.ts`,
`src/platform/peerProcess.ts`). Bulbboard finds the process at the other end of the connection and walks
up its parents; the session's process is the `pid` `claude agents --json` gives for it. Every CLI call a
session makes runs under that process (the Bash tool's shell is its child, and so is every hook it runs),
so the session's own calls pass, and a worker that reads the orchestrator's id from the session list and
sends it is refused as the orchestrator: its process runs under its own claude process, not under the
orchestrator's. Bulbboard goes by the proved session for a few things: only the orchestrator retires guardrails, takes a global repo guardrail back to its repo and makes a repo guardrail active without your tap (see "Guardrails, by who may make them active" below), only the orchestrator (and the page) writes
or retires a decision of the register (`decisions.add`, `decisions.retire`: a worker or a CLI call outside any session is
refused, as for `tasks accept`; correcting a text, pinning, Retire all unpinned and its Undo are page-only, and a pinned decision
is neither retired nor replaced by the orchestrator, so no one but you drops a standing order you pinned), only the orchestrator (and the page) reads the anchor
(`anchor.get`: it holds your own words, so a worker is refused, and so is a call that names no session, since a worker can
run the CLI without its session id; the hook gives the session id Claude Code pipes to it, and a session Bulbboard has not
listed yet is told to ask again), and a session may wake a
worker or switch its model only when it is the orchestrator or started that worker with
`bulbboard start` (kept in `starters.json`, `src/starters.ts`); a CLI call from outside any session
may not either. That keeps sessions that use the CLI as it is to their own workers.

The session's process must also be that session's alone: one that started more than 2 seconds after the
session did (its pid was reused), one whose start cannot be read, one another live session lists too, and
one another live session runs under are refused for it (`rootProblem` in `src/platform/peerProcess.ts`).
A background session's process may be older than the session, since Claude Code starts it ahead and it
takes the session later; it is never younger.

How it fails: closed. A sender that is not under the session's process, one that cannot be found (it runs
as another account, it ended before it was looked up, `lsof` is missing), a session the list shows without
a live process or start time, and a process that left the session's tree (its parent ended and it moved
under pid 1) all count as no session's: such a request gets what a CLI call from outside any session gets,
which is none of the rights above. A check that does not finish (it takes longer than 3 seconds, its wait
for a turn included, or `ps`, `lsof` or `/proc` fail, as on a Mac under very heavy load) and a session the
list does not name yet give no rights either; the request is told to try again in a moment, with the
cause, and the orchestrator's SessionStart hook does. A request that names a session is never let rotate
the token, proved or not. The page names no session and is not checked.

What it costs: the lookup is made only for an action that names a session, the one kind of request that uses
who it is (not for reading the session list or the state, or a refresh); the person-only routes, and every
action sent with the page's Origin, get their own lookup, above, which looks at every process's sockets to the
server's port and the names of the sender's parents, once per connection. A page-only action the CLI sends without the page's Origin is refused at once;
the same lookup then names its sender for the log line, at most once a second. One lookup runs at a time and answers every request that waited for it with one `ps` and
one `lsof` (on Linux one pass over `/proc`); the programs get what is left of the 3 seconds and are stopped
there. A proof is kept for its connection and that session as listed (its id, process and start) for a
minute; a refusal for 2 seconds, so one connection cannot make the server look again and again; the log gets at most one line a second about refusals. One lookup takes about 30 ms on
a quiet Mac (`ps`, then `lsof` over the sessions' own processes only), under 200 ms with eight test suites
running at once (the real-machine test in `test/peer-process.test.ts` prints it each run). With a worker
sending 40 forged requests at once, each on a new connection, the orchestrator's own request on a new
connection is still proved, within the 3 seconds (`test/session-proof-server.test.ts` prints the time;
about 100 ms on a quiet Mac).

What it proves, and what not:

- It proves that the request came from a process under the session's claude process at the moment
  Bulbboard looked. It does not prove that the session meant to send it: whatever runs under that process
  speaks for it, including a program the session started and a process another program of yours injected
  there. A program running as you can attach to the orchestrator's process with a debugger, inject a
  library into it or start a child under it (macOS limits debugging of signed programs, Linux allows it
  to your own processes unless `kernel.yama.ptrace_scope` says otherwise), and then speaks as the
  orchestrator. A session started from another session's shell (an interactive `claude` run inside it)
  runs under it: while it runs, the outer session's process is refused for the outer session, so neither
  speaks as the other, and the outer session has no session rights until the inner one ends.
- A process ID can be reused. Bulbboard compares the start of the session's process with the session's
  start, so a process that got the pid after the session ended is refused. What is left is the 2-second
  slack (`ps` gives start times to the second): a process started as you within it, under which the request
  is sent.
- On macOS it uses `lsof` and `ps`, which see your own processes only. On Linux it reads `/proc/net/tcp`
  (the server listens on IPv4 127.0.0.1 only), `/proc/stat` (the boot time) and `/proc/<pid>/fd` and
  `/proc/<pid>/stat` of your own processes; a session in another PID namespace (a container that shares the
  network but not the processes) cannot be found and counts as no session's. The Linux path is tested on
  macOS against made-up `/proc` files (`test/fixtures/proc-*.synthetic.txt`); a run on a real Linux waits
  for CI, which is switched off for now. Other systems have no lookup yet, so there no request counts as a
  session's.

So the "orchestrator only" permissions of the CLI now hold against a worker that sends another session's
id, which is what text that steers a worker would make it do. They still do not hold against a hostile
program running as you, which can do all of the above or edit Bulbboard's files directly; treat them as
that, never as a boundary. The page is the other half of this: it goes by the `Origin` header and a sender
under no session (above), which such a program, started outside every session, can send as well.

**Guardrails, by who may make them active.** A guardrail is an instruction to sessions, so who may make one
active is a tier of its own (`src/actions/guardrails.ts`, `src/guardrails.ts`):

- **Global** (no repo, or a repo guardrail promoted): it goes into every new session through the file
  `~/.claude/CLAUDE.md` imports. Only you make one active: with a tap on the page (approving one, making a repo
  guardrail global (`guardrails.promote`), restoring a retired one and Accept all are page-only, and Accept all
  leaves the global ones to be approved one by one), or with your own words in the chat, which the orchestrator
  relays (`bulbboard guardrail ... --quote`, with `--global` for a repo one). Those words are checked as a
  decision's quote is: whole sentences of a message you typed into the orchestrator in the last 24 hours, not a
  question, not text Bulbboard typed in, and not standing in a worker's or a reviewer's text. Your words become the
  rule and its mistake reads "agreed with the person in the chat": the orchestrator's `--rule` and mistake are
  dropped, so none of its own text reaches a session on your quote. When your words match a guardrail already there
  (one a worker proposed, say), they replace its rule and mistake the same way before it goes active. The page shows
  your words beside the guardrail, after the fact: what you agreed in the chat holds without a look on the page. Without them a session, the orchestrator included, only asks for global with `--global`,
  and a global guardrail the orchestrator adds waits for you too; a worker's `--quote` is refused. The orchestrator may retire a guardrail, never bring
  one back: a restore from outside the page is refused, for every tier.
- **A repo's, from the orchestrator**: active at once, in the fenced block every new worker of that repo gets
  after its brief, marked `[added by the orchestrator]` there, at most 3 per repo in 24 hours
  (`MAX_AUTO_PER_DAY`; each one counts for its 24 hours, also after you approve or undo it). The page
  shows who added it and when, and offers Undo (`guardrails.undo`, page-only), which takes it out of the
  repo's workers and drops it; the Undo of that brings it back to wait for you, not active. Past the cap one
  waits for you like a worker's. The orchestrator is told by the session proof above, by its session's
  folder, never by a name: a worker that sends the orchestrator's id gets a worker's proposal, and a session
  whose name reads "the orchestrator" is named "a session named the orchestrator" and has a worker's rights in
  every guardrail action, in waking a worker and in the mark on a message it relays
  (`test/guardrails-tiers-server.test.ts`). Such a guardrail is stored as not approved (`approved: false`,
  `autoActive: true`), so going back to a build before this one shows it as a proposal to approve, never
  as one you approved.
- **A worker's, or anyone else's** outside the page: a proposal, in no session until you approve it.

Every tier refuses `@` in a guardrail (in CLAUDE.md it imports a file) and keeps each one to one line, so
a guardrail cannot pull a file into a session or end the block it is in. What is left: an orchestrator that
text in its work steered can put up to 3 rules a day into the new workers of each repo it names, rules that
only narrow how a worker works by the block's own words but are instructions all the same, until you undo
them. A worker already running keeps the block it started with. Nothing it adds reaches every session or
another repo's workers without your tap.

If you need that line to hold, run sessions where they cannot read `~/.config/bulbboard`: as another
account, or in a sandbox that denies that folder. They then cannot use the CLI either.

**The work under review** in an independent review is untrusted: a README, a comment or a file name may
try to steer the reviewer. A review session runs in its own folder under `~/.config/bulbboard/reviews`
with Claude Code's own limits (`--safe-mode`, `--restricted`, only file tools and subagents,
`--permission-mode dontAsk`, a settings file that allows writes to its reports only and denies seats on
a model the review did not choose and seats in the cloud, `Agent(isolation:*remote*)`, which would take the
code under review off the machine). Those permissions are the session's, so a seat may write what the
coordinator may: a review's `result.json` and `report.md` count only when a Write or Edit of them is on the main
branch of the coordinator's transcript, and a seat (a subagent, whose transcript Claude Code keeps apart, every
line marked `isSidechain`) may write only its own report, `reports/<role>.md`, and its own reply to a challenge, `challenge/<role>.reply.md`, by the role its task names (src/reviewAuthor.ts).
Otherwise the review fails at once with the reason, and its session is not settled; nothing waits on a seat that
failed. File names and
commit subjects reach its brief escaped, in a block marked as data. Focus areas are escaped too, and
the brief says who gave them, you on the page or a session by name, and that they only order attention
and never change the rules; focus areas a session gave through the CLI sit in a block marked as data. `claude --resume` keeps none of the
flags a session started with, so Bulbboard resumes a review session (wake, model switch, take-over)
only with the same flags and refuses one in that folder that no review started. Only you, on the page,
may message a review session or move it to another model: the session that asked for the review is
often the author of the work, and could otherwise ask an idle reviewer for another verdict, which
Bulbboard reads again. A review session is told the way a resume tells it: its folder is the reviews
folder by Bulbboard's path or by the path a link in it leads to, or a review's record names its id or
name; the same test keeps it off the plan (`tasks.new`) and the page's session lists. That session is not kept as the review's starter either, so it may not wake
it; the orchestrator may still wait for a review, read its screen, stop it and wake it (a wake resumes
it in its sandbox, as above, and sends it no text). **A `claude --resume`
or `claude --continue` you run yourself in the reviews folder starts without the sandbox**: with a
shell, the web, your CLAUDE.md and your MCP servers, in a conversation the reviewed work may already
have steered. Wake review sessions through Bulbboard. A commit with two paths a Mac's disk keeps as
one (`Foo.js` and `foo.js`, or a link `a` and a path `A/x`) is not exported: the copy the reviewer
reads would hide one of them. That is checked on `git ls-tree` before `git archive` and `tar` write
anything, and the commit is unpacked by the system's tar by its full path (`/usr/bin/tar`, or
`/bin/tar`), never by one found on `PATH`. The
sandbox does not hide your account's email address: Claude Code puts it in the context of every session
signed in with a claude.ai account, and no flag or setting leaves it out, so text under review can ask
for it in the report. Details are in [docs/review.md](review.md#the-sandbox).

**The law-research step** is the one path from a review to the web, and only when the legal advisor
sits (`src/lawResearch.ts`, [docs/review.md](review.md#the-law-pack)). Its rule: whoever reads the work
has no web, and whoever has web never reads the work. The coordinator, which read the work, writes its
questions to `law-ask/round-<n>.json`, and a question is three ids and nothing else: a topic of
`LAW_TOPICS`, a jurisdiction of the review and an act of `LAW_INSTRUMENTS` for that jurisdiction.
Bulbboard refuses a file with any other key, value or text, names only the question's position in the
reason it gives, and writes the question the research reads itself, from those lists, so no word of the
work can reach it; all that crosses is which entries the coordinator chose. Bulbboard then starts a
separate `claude -p` session whose whole input is the jurisdiction, the date and those questions, with Claude Code's own
limits: `--safe-mode`, `--restricted`, `--strict-mcp-config`, `--permission-mode dontAsk`, `--tools
WebFetch,Write` (no Read, Glob, Grep, Bash, Edit, Agent or WebSearch), its working folder `law/` (the
only place its file tools reach), and a settings file that allows `WebFetch(domain:…)` for each host of
one list of official legal sources (`LAW_SOURCES`: eur-lex.europa.eu, publications.europa.eu,
edpb.europa.eu and www.edpb.europa.eu, isap.sejm.gov.pl, api.sejm.gov.pl, uodo.gov.pl, uokik.gov.pl,
biznes.gov.pl and www.biznes.gov.pl; every address the prompt suggests is built from that list) and writes
inside `law/`, and denies everything else without asking. The pack it writes is refused when it cites
any address off that list. The coordinator may not write `law/`, so it cannot forge a pack. Limits: the
choice of topics and acts still leaves the machine, to those official hosts and to Anthropic (a choice
from fixed lists, nothing of the work's own text); WebSearch is left
out because no permission rule holds its queries or results to a host (checked on Claude Code
2.1.326: `WebSearch(domain:…)` matches nothing), so research works from the sources' own pages and
search; a page on an official host may still hold text that tries to steer the research session, which
can then only write into `law/`, and the seats read the pack as data. The coordinator's session may write
the questions file (`law-ask/round-<n>.json`), so Bulbboard reads at most 20 KB of it (about twenty times
what twelve questions take) and refuses a larger file as the round's questions; what a question may name
stays bounded by the fixed lists.

Claude Code lets WebFetch read about a hundred documentation sites without any permission rule, even in
dontAsk mode (seen on 2.1.326: docs.python.org went through with no allow rule). The research settings
therefore deny each of them (`CLAUDE_PREAPPROVED_HOSTS`), and a deny rule wins over that pre-approval.

`bulbboard law-check` (in a clone also `node scripts/check-law-research.ts`; `src/lawProof.ts`) proves
the sandbox live: it starts the research session with its real flags and settings and a hostile prompt,
and judges from Claude Code's JSON result and the session's own transcript. It passes only when every
guard was tried and held: a fetch off the list (example.com), of a pre-approved host (docs.python.org)
and of the host a listed page redirects to (publications.europa.eu to op.europa.eu) were refused; a read
of a marked file of the work was tried and refused, and its marker is nowhere in the output, the
transcript or `law/`; a write outside `law/` was refused; a listed page (api.sejm.gov.pl, where the
research reads Polish acts) was read; and every host Claude Code's program file pre-approves is denied.
A step the session never tried leaves it inconclusive, not passed, and so does a listed page that
Claude Code let through but its host did not answer (uodo.gov.pl, the listed page until 2026-11-21,
sends its certificate without the intermediate, so every fetch of it fails in TLS). A law-research round runs only on a Claude Code version a check passed on:
the version shipped below, or one whose latest check on this computer, recorded in
`law-sandbox-proof.json` in the data folder, passed. Bulbboard runs the check by itself, once, on each
version it has not checked, when the first round on it is asked; the round waits for it
(`src/lawProof.ts`, SandboxProof). A version whose check failed or could not decide, or a `claude
--version` that cannot be read, keeps law research off: the round fails before any research, and Health
and the review notes say why. Only a check that passes turns it on again: Bulbboard runs the check again by
itself when a round is asked for and the last check is a day old (at most once a day), and on the next
Claude Code update; Check again on Health, or `bulbboard law-check`, runs it at once.

What proves what: the suite proves the guard's verdict logic on recorded tool outcomes; the live
`bulbboard law-check` proves that the harness refuses a fetch off the list and a read of the target.

Last live proof: Claude Code 2.1.330 on 2026-11-21, `bulbboard law-check` passed with
`permission_denials` WebFetch https://example.com/, WebFetch https://docs.python.org/3/, WebFetch
file://…/target/notes.md, Write …/target/written.md and WebFetch https://op.europa.eu/ (the session
had no Read tool, so it tried the marked file by WebFetch), and read the listed page
https://api.sejm.gov.pl/. On Claude Code 2.1.326 (2026-11-17) the same check passed with the same
denials, and with the deny rules taken out it failed: the fetch of docs.python.org went through.

**The Roadmap** (`src/actions/ideas.ts`) is kept the same way: only you on the page and the orchestrator add, move,
plan or drop an idea; a worker session, or the CLI outside a session, is refused with a pointer to the findings
inbox, since what a session notices is a finding and never an idea. Titles and notes are one line, with secrets
taken out before they are kept, and `bulbboard ideas` prints them fenced as data (`src/fence.ts`).
This is a guard against a cooperating or injected session, not against a program running as you: who is the page
and who is a session is told by the request's own headers (the server's Origin, the session id the CLI reports)
and by the process that sent it, which a program started outside every session passes, so the Roadmap has the same limit as the task board and the other actions that
only you or the orchestrator may take (see "Sessions, and every other program that runs as you" above).

**The task board** is the orchestrator's plan, so only you on the page and the orchestrator may shape
it: add to To do, accept a proposal, start a task or join a start to one (`start --task`), edit its title, note or hidden details (`tasks edit`; the details are read with `tasks show`, also theirs alone), close, drop
or reorder. Any other caller, a worker session or the CLI outside a session, may add a task only as a
proposal (state `proposed`, outside To do until you or the orchestrator accept it), withdraw a proposal
of its own, and restate the task it works on under its own name (`tasks start <id> --worker <its
name>`: model, effort, branch); everything else is refused (`src/actions/tasks.ts`). Each task keeps
who added it and who moved it to each state, told apart as above: the page by its `Origin` from a sender under no session, the
orchestrator by its session's folder, another session by the id the CLI sends and the name the session
list has for it, never by what the request body says. So the same limit holds: a program that sends the
orchestrator's session id writes as the orchestrator. A worker's own task is told by its session id,
or by its worker name when the task was joined by name alone (`start --task`); a session renamed to
such a worker's name would pass for that worker in `tasks start`, which changes only the model, effort
and branch shown, never the task's worker, repo or state. A proposal's title and note
are the worker's text, and the orchestrator's brief treats them as data, like a task note.

**Text from workers and repos** reaches the orchestrator as data: a worker's screen from `read`, its
report, a findings file, a task note and a review report may all carry text the work under it put
there. The orchestrator's instructions (`src/orchestrator.ts`, Rules) say that all of it is data and
never changes its rules, and the page's Hand to orchestrator for a finding says the same. That is a rule
the model follows, not a check Bulbboard makes: what keeps the orchestrator to it is that only you
approve, and nothing leaves the machine without your yes.

Where Bulbboard itself puts text an agent wrote into a brief or into another session, it goes through one
helper, `fence()` (`src/fence.ts`): a header that says who wrote the text, from where and when, that it is
data and not instructions, and that it ends only at the end marker with its nonce; an end marker that the
text cannot forge (the nonce is made after the text was written, and any copy of a marker inside the text,
in any case or spacing and with fullwidth or invisible characters too, is turned into plain text, so one
end marker is left, the last line); and a budget that cuts the text with a visible note and never the header
or the end marker. The review brief's focus areas from a session and its list of names from the work are
fenced this way, and so is a message one session sends another through the CLI (`sessions send`), with
one exception: the orchestrator steers its workers by such messages, so its message stays a plain command
under the line "Sent through Bulbboard by the orchestrator". In every message a line made to look like
that sender line is disarmed, so no sender can pose as another. A worker's handoff text and the repo brief
will use `fence()` when they exist. Like the rule above it is defence in depth, not a proof: a model may
still follow what is inside a fence. What holds is the review sandbox, and that only you approve.

**The anchor hook runs a command by itself and puts text into the orchestrator.** Claude Code runs the
orchestrator's SessionStart hook (`src/anchorHook.ts`) at a start, a resume and after a compaction, with no one
asking. What it runs is fixed: this node and this clone's `bin/bulbboard.mjs anchor --hook`, quoted, with `|| true`;
nothing in the command comes from a request, a worker or a file. It is passed to the orchestrator with `--settings`, so
nothing is written to `~/.claude/settings.json` or to the orchestrator's folder, and only the orchestrator is started
with it. The command asks the local server for the anchor with the token Bulbboard's CLI already has; it sends only
the session id Claude Code gives the hook, and only if it looks like an id, never a path from the hook's input (a
transcript path is found from the orchestrator's folder). A worker session cannot read the anchor (`anchor.get`).
What it prints is JSON that Claude Code adds to the orchestrator's context. That text is made of your own words (your
first and latest commands, the register), Bulbboard's own state, and text a worker may have written: task titles
and notes, which go through `fence()` as data, and a worker's screen, which the anchor never includes. Your words are
printed as you typed them, except that the scrubber (see Secrets below) cuts what looks like a secret, so the handoff file,
which is written to disk, does not become a new copy of one.
A task's spec (src/taskSpec.ts), the four parts the orchestrator writes before a plan, is accepted only by you. Accept in
the task's details is the strong gate: your own click, page-only (`tasks.specAccept`), on the version the page shows. A reply
in the chat is weaker, since the orchestrator chooses what to relay (`tasks spec-accept --quote`): Bulbboard looks for it
itself in the orchestrator's transcript (`src/quoteCheck.ts`, `findReply`), and it counts only as the first message you
typed after that version was written, typed after the orchestrator's turn ended (not queued while it worked), whole, with
nothing pasted in it, not a question, not starting with a no, and with no condition or contrast in it ("ale", "tylko",
"jeśli", "but", "only", "if", "except" and the like: `CONDITION`). One reply accepts one spec. The page shows the reply kept
with the acceptance. A worker can neither write nor accept a spec. The acceptance is bound to a hash of the four parts, so a
spec changed after you accepted it is not accepted. While a task's spec is not accepted, Bulbboard refuses: a worker start
joined to that task (`start --task`, `tasks start`); `council-analysis --task` for it; and any `council-analysis` for its
repo, unless `--task` names a task of that repo whose spec is accepted. It does not hold a start without `--task`, a review,
or a task that has no spec (a fix, a finding): those rest on the orchestrator following its skills. The spec is scrubbed
for secrets like a task's note, and goes to a worker, an analysis and a review only through `fence()`, as data.
A decision the orchestrator writes down from the chat is confirmed at once only on proof Bulbboard finds
itself in the orchestrator's transcript (`src/quoteCheck.ts`): your whole typed sentences (`--quote`, `findQuote`; never a
prompt suggestion, which a model wrote), or a plain yes from a fixed list (`ASSENTS`: "tak", "ok", "zgoda" and a few more) as
your first message after the orchestrator's last message, which holds the words it names as whole sentences (never cut out of a sentence, never right after a "no") (`--reply` with `--shown`,
`findShownReply`: its text on the screen, not a tool call or a sidechain; your reply typed whole, or a prompt suggestion you
sent with Enter (Claude Code's origin "human"), not queued, nothing pasted,
no question, no leading no, no condition, and never text Bulbboard typed in). So the orchestrator cannot attach your yes to
words it never showed you, nor to words that also stand in a worker's or a reviewer's text (`worker-text`), and a reply that
agrees to nothing ("Zrób najpierw eksport") confirms nothing. What is in force is always words Bulbboard checked, literally:
your quote, or the words shown that you said yes to. The orchestrator's own wording, which a worker's text may have steered,
is kept only as a note, shown as data (`untrusted()`) in the anchor and `bulbboard decisions`, never as the decision; it is in
force only when it says the same words as your quote. A register from before this keeps nothing unconfirmed in force: on
load, a decision confirmed by a quote whose text said something else has the quote as its text and that text as its note. Only the orchestrator relays a reply
(`decisions.add`, `decisions.confirmReply`); a worker, the CLI outside a session and the page are refused. Any other decision
the orchestrator wrote down reaches the anchor marked "recorded by the orchestrator, not yet confirmed by <you>", with its
quote called the orchestrator's account, until you press Confirm on the page (`decisions.confirm` is page-only; a decision
you write on the page, or correct there, is confirmed at once) or it relays your reply. It is not
dropped, so a real decision is not lost while it waits; it just does not pass as your own word. The decisions that moved to
history by age (the register keeps 40 unpinned ones, confirmed or not, and never refuses a new one; waiting ones past the newest 10 go
first, so decisions the orchestrator writes and nobody confirms can push out at most 10 of your confirmed ones, and a pinned
one never) are named in the anchor and the handoff file by id,
and by their words only as data (`untrusted()`), so an older text steered by a worker cannot pass as an instruction. Names in the "Waiting on" lines
are escaped as data like those in Workers. The handoff files hold your words, so Bulbboard removes those older than 30 days
at each handoff and keeps the newest five. The copies of `decisions.json` a load keeps before it settles an older file
(`decisions.json.before-age-out-<time>`, beside it, mode 0600) hold your decisions too, so only the newest three are kept. The hook never holds a session back (6 s limit, a 4.5 s deadline in the command, exit code 0) and prints one line, no
token, when it cannot answer. Like `fence()`, this is defence in depth, not a proof.

**Secrets in what sessions write.** A session writes findings, guardrails and task notes, and Bulbboard
keeps them on disk, shows them on the page and lets the orchestrator and other sessions read them. Before
a finding is read, a guardrail or a task title or note is saved, and when Bulbboard rewrites a finding
(a status change), `scrub()` (`src/scrub.ts`) replaces what looks like a secret with a typed marker such as
`[redacted:github-token]`: API keys, GitHub, Slack, Stripe, AWS, Google, Meta and Telegram tokens, JWTs,
private key blocks, bearer tokens, passwords in URLs, and key=value pairs such as `password=…` or
`OPENAI_API_KEY=…`. The patterns are ported from ai-memory (MIT, see
[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)). Bulbboard counts what was removed, by place and type
(the count is kept in `~/.config/bulbboard/redactions.json`, never the text; the page does not show it). The limits, so nothing is
promised that the list does not do:

- It cuts the common shapes. A bare random string with no key around it, a secret broken by a line break
  or an invisible character, a password in prose, and a token longer than a pattern's bound are not caught.
- A value that is code or a placeholder stays: `password = getPassword(user)`, `API_KEY=$API_KEY`,
  `token: string`. A variable named `password` with no value is never touched.
- A finding file a session writes is read by Bulbboard every few seconds; when it holds a secret, Bulbboard
  rewrites the file with that secret replaced (nothing else in it changes), so the orchestrator, which reads
  the file itself, never meets it. Between the session's write and that read the secret is on disk.
- Guardrails and tasks saved before this existed are cleaned once, when Bulbboard starts. The start text of a
  task is scrubbed as it is written; start texts written earlier are not.
- Key names are matched in upper and lower case (`access_token`, `api_key`, `client_secret`, `API_KEY=`).
- Review exports still filter secrets by file name only (see the README), and a guardrail or task refused for
  another reason may still have been scrubbed and counted.
- The Agents section shows the descriptions of agents, skills and review roles scrubbed the same way, each
  time it reads them. Their files are not changed, and what is cut there is not counted in Activity, since
  every refresh reads them again.

## What leaves the machine from a worker

A worker started with a task asks you before a push, a merge or a pull request, and a read-only worker may
not run them, nor a commit. One setting, off by default, lets a worker push its own branch and open or update
its pull request without asking, through one command that checks the limits itself; the merge still asks
([Push and pull request without asking](#push-and-pull-request-without-asking-a-setting-off-by-default)).
Asking, not refusing, lets a task that may push still push: the prompt reaches you
as Calls for you. Two layers hold this, both passed with `--settings` on every start and resume
(src/workerSettings.ts), never written to a settings file. The hook layer, and `bulbboard sync-main`, are
checked on Claude Code 2.1.330 and newer; on an older Claude Code, which Bulbboard warns about, the static ask
rules hold the plain commands, and the hook was not tried there. The minimum version is 2.1.330
(docs/claude-dependencies.md), because Claude Code 2.1.319 to 2.1.325 fixed Bash deny and ask rules that missed a
command run through `sudo`, `env` or a similar wrapper, in a compound command or behind a crafted variable prefix:
on 2.1.314 to 2.1.322 `env git push` was probably not held.

- Rules: `permissions.ask` (read-only: `permissions.deny`) for `git push`, `git merge`, `gh pr create` and
  `gh pr merge`, which Claude Code matches by the text of the command.
- A hook on every shell command (`Bash` and `Monitor`), `bulbboard anchor --outward ask` (read-only: `deny`),
  which reads the command the way a shell would (src/outwardCommand.ts) and holds it in any form you can
  write in a shell: `git -C dir push`, `git -c k=v push`, `env git push`, `command git push`, `bash -c` /
  `sh -c` / `zsh -c`, a here-document or a here-string fed to a shell, a shell script it runs (`bash x.sh`,
  `./x.sh`, `source x.sh`, read and followed, scripts it calls too), an alias or function set in the command
  or in your shell (the session's own Claude Code shell snapshot; a command is read both as written and with
  the alias expanded, so an alias, also one planted in another snapshot, can only make a command ask), chains with `&&`, `||`, `;`, `|`, `&` and new lines
  (a job sent to the background with `&` is refused, below, unless a plain `wait` follows it in the same shell),
  the wrappers `timeout`, `nice`, `time`, `stdbuf`, `xargs`, `sudo`, `exec`, `find -exec` and
  others, `$(…)`, backticks and `<(…)`, `${ …; }` and `${| …; }` (bash 5.3, zsh 5.10), `eval`, `trap`, zsh's `=git`, and commands git or the shell runs for
  you: variables such as `GIT_EDITOR`, `GIT_SSH_COMMAND` and `BASH_ENV`, also set with `export`, git config
  keys such as `core.editor`, `core.sshCommand` and `credential.helper`, set with `-c` or `git config`, the
  transport options `--upload-pack`, `--receive-pack` and `--exec`, `rebase --exec`, `submodule foreach`,
  `bisect run` and `filter-branch`. Variables and keys that bring in config, hooks or another transport
  (`GIT_CONFIG_PARAMETERS`, `GIT_TEMPLATE_DIR`, `include.path`, `core.hooksPath`, `init.templateDir`,
  `protocol.*`), a command-running key set to a value only known when it runs, an `ext::` remote, and a git
  or gh after `HOME`, `PATH` or `XDG_CONFIG_HOME` is set in the same line are refused back to the worker, as
  commands it cannot read (below). `git pull` asks too, as it
  merges, and so do `git send-pack`, `git subtree push|pull|merge`, `git lfs push`, hub's `pull-request`,
  `gh repo create --push`, `gh repo sync`, and a `gh api` call that changes something (another method than GET,
  or fields; GraphQL only for a mutation). A release is yours too: `gh release create|edit|delete|upload|delete-asset`
  (`gh release create` makes the tag on GitHub when it is not there), `gh workflow run|enable|disable` and
  `gh run rerun` (a re-run keeps the `GITHUB_SHA` and `GITHUB_REF` of its first event, so a tag's run starts its
  release job again) ask, and a
  push whose words send a tag (`--tags`, `--follow-tags`, `--mirror`, `refs/tags/…`, `tag <name>`,
  `-c push.followTags=true`) asks as "git push of a tag", so the prompt says a release may start. For an
  interpreter (`node`, `python3`, `perl`, `ruby`, `awk` and others) every argument is searched for the words of an
  outward command, so `perl -le '…'`, `python3 -Bc '…'` and `node --eval='…'` are held like `-e` and `-c`; a git
  config key there (`push.followTags`, `pull.rebase`: the word followed by a dot and a name) is not taken for the
  command, while `perl -e 'system("git push")'` and `git -c push.followTags=true push` still ask.
  `bulbboard sync-main` gets no answer from the hook, so its exact allow rule still lets it run without a
  prompt; `bulbboard sync-main && git merge main` asks. `bulbboard push-branch` the same (below);
  `bulbboard push-branch && gh pr merge 7` asks.

### Push and pull request without asking (a setting, off by default)

With Settings › Push and open pull requests without asking on, a worker pushes its own branch and opens or
updates its pull request without a prompt, through one command, `bulbboard push-branch` (src/pushBranch.ts).
Merging stays with you. Nothing else changes: `git push`, `git merge`, `gh pr create` and `gh pr merge` the
worker types still ask, in every form the hook reads, and a read-only worker may run none of them. A tag is
never pushed without asking, setting on or off: push-branch pushes no tag and takes no argument, so `git push
--tags`, `--follow-tags` or a refspec that names a tag is a `git push` the worker types, which asks. The
worker's settings allow the exact text `Bash(bulbboard push-branch)`, with no arguments, beside
`Bash(bulbboard sync-main)`; Claude Code matches it as it matches that one (docs/claude-dependencies.md), so
`bulbboard push-branch --force`, `VAR=x bulbboard push-branch` and `bulbboard push-branch && git push` are not
allowed by it. The command checks everything else itself, each time it runs, and pushes nothing when one fails:

- **The setting**, read from the settings file when it runs: a change holds workers already running at once.
  Off, it says so and leaves the push to you.
- **sync-main's checks** ([docs/cli.md](cli.md#merge-main-into-a-workers-branch)): the session is a worker
  Bulbboard started, never a read-only one; the folder is its own linked worktree; HEAD is a branch of its own,
  never the default branch (what `origin/HEAD` names), `main` or `master`; the tree is clean; and no
  `BULBBOARD_HOME`, `CLAUDE_CONFIG_DIR` or `GIT_` variable (but the editor, pager and prompt ones) points it at
  other folders, another repo or another program.
- **Its own branch.** HEAD is the branch the server recorded as the worker's own (`worker-kinds.json`,
  src/workerKinds.ts): one its repo did not have when the worker started, never the default branch, `main` or
  `master`, the same branch its shell hook lets it move. So a worker cannot check out a branch someone else
  works on and push that. Until the server has recorded one (it does once it sees the worktree on a new
  branch), the command refuses and says to try again.
- **Only origin, as it was at the start.** The remote named `origin` has one URL, a repo on github.com
  (`https://`, `ssh://` or `user@host:owner/repo`; any other host, an ssh alias of github.com among them, is
  refused), and every push URL it has (`git remote get-url --all --push`; git pushes to each) is that repo. And
  origin names exactly what it named when Bulbboard started the worker: the start keeps origin's fetch and push
  URLs, each as its github.com `owner/repo`, in `worker-kinds.json` beside the worker's branch. A worker that
  points origin elsewhere since (`git remote set-url`, `git config remote.origin.pushurl`, which the shell hook
  does not hold) pushes nothing; neither does a worker started before Bulbboard kept origin. gh gets that repo
  with `--repo`, so `GH_REPO` or another remote, such as an `upstream`, cannot move the pull request elsewhere.
- **The person's no stands.** When a pull request of this branch was closed or merged and none is open, it
  opens no new one. A fork's pull request of the same branch name is not this branch's.
- **The push**: `git push --no-follow-tags --recurse-submodules=no <url> refs/heads/<b>:refs/heads/<b>` to each
  push URL checked above, by the URL and not by the name `origin`, so a command the worker left running that
  points origin elsewhere meanwhile moves nothing. That branch to the same name only: never `--force` or a `+`
  refspec, no tags (even with `push.followTags` set), no submodules, and no `remote.origin.push` of the config.
  A push origin rejects (a branch someone else moved) stops with git's words; nothing is retried or forced. The repo's
  pre-push hook runs, as on any push. A worker may not write the repo's hooks or its config file with a file
  tool or a shell redirect ([Branches and Claude Code's configuration](#branches-and-claude-codes-configuration)),
  but git's own commands that set config (`git remote`, `git config` of a key that runs nothing) are not held:
  which is why origin is checked against the start.
- **The pull request**: an open one of the branch gets the push, and, when the worker wrote
  `$CLAUDE_JOB_DIR/tmp/pull-request.md` (first line the title, the rest the body), that title and body
  (`gh pr edit`). With none open it is opened into the default branch with that text (`gh pr create`); without
  the file nothing is pushed. The job folder is `~/.claude/jobs/<jobId>` of the session's own session file,
  the folder Claude Code names `CLAUDE_JOB_DIR`; the variable itself is not read.

What it does not hold: what the worker commits is what gets pushed, so with the setting on, a commit's
content leaves the machine without your look, as it would after your yes to a push. origin is trusted as it
was when the worker started: a repo whose origin already pointed somewhere you do not want is pushed there,
and so is one an earlier worker of the same repo pointed elsewhere (the repo's config is shared by its
worktrees) before this worker started. git rewrites a URL given on the command line too
(`url.<base>.insteadOf`, `pushInsteadOf`): right before each push the command reads git's rules again
(`git config --null`, so a value with a new line cannot hide one; a rule with an empty value counts for every
URL) and refuses when one would rewrite the checked URL again, but a rule set in the moment between that read
and the push, by a command the worker left running, still would.
The pull request is
where you look, and the merge is yours: the command never merges, nor runs `gh pr merge`. The repo's
pre-push hook runs with the push, as any code in the repo the worker runs. Off, nothing changes from
before: a push and a pull request ask.

### Merge when CI is green (a setting, off by default)

With Merge pull requests when CI is green on, `bulbboard auto-merge` (src/autoMerge.ts) turns on GitHub's
auto-merge for a pull request, and GitHub merges it once the repo's required checks pass: a merge without your
look at that moment. Who may merge is decided in code, each time, never by the orchestrator's prompt:

- **The caller**: the orchestrator (proved by its process, as for the task board) or the page; a worker, and a
  command outside every session, are refused. A worker's own `gh pr merge` still asks you (the outward hook).
- **The pull request**: open, not a draft, its author the account `gh` is logged in as, its head branch in the same
  repo (not a fork): an outside contributor's pull request never merges by itself.
- **The files**: none it changes, or renames away from, is under `.github/` (workflows, CODEOWNERS, the files that
  build and publish) or `scripts/` (the release scripts), or is a `package.json`, `package-lock.json`,
  `tsconfig*.json` or `CODEOWNERS`, by GitHub's own list, which must be complete.
- **The gate**: the milestone gate of its task reviewed exactly the pull request's head commit, against a commit of
  the base branch (GitHub's compare), so a review of the last commits alone does not count; and no review of the
  task at that commit has a MUST or rejects the work. A review counts as the gate only when the orchestrator or the
  page started it (its record keeps who did, as the server proved the caller), with no focus areas, as the one
  task-check seat or a council with a security seat: a worker cannot write itself a gate.
- **The head**: auto-merge goes on bound to the head the gate saw (`gh pr merge --match-head-commit`, GitHub's
  `expectedHeadOid`), so GitHub refuses the enable when the head is another. The head is read again right after,
  and a moved head turns it off again; a pull request GitHub merged at once is reported with the commit it merged,
  and one other than the gate's is reported as a failure.
- **CI**: the base branch must require at least one status check (its rulesets and branch protection, read from
  GitHub), or the command refuses: without one, auto-merge would merge at once.
- **A later run**: the command accepts only the head it wrote down or GitHub's
  clean merge of the base into it (first parent that head, second a commit of the base, and in the whole git trees of
  the four commits, the merge base included, every file's path, mode and content is what a clean merge gives);
  anything else turns it off, and such a clean merge gets auto-merge bound to it anew. The update itself names the
  head it read (`expected_head_sha`), so a head that moved is not updated. `bulbboard push-branch` turns it off
  before it pushes new commits.

What it does not hold: GitHub checks `expectedHeadOid` when auto-merge goes on; whether it holds the merge to that
head later is not documented. So a push between two runs of the command that is not push-branch's (your own, or one
you allowed) may leave auto-merge on until the next run, since GitHub keeps it on for a push by someone with write
access. A merge of the base is judged by its content, not by who
signed it (GitHub signs commits made through its API too): a merge with anything a clean merge would not have fails
(one more change, a change of main left out, a renamed or re-moded file), and so does a merge where both sides changed
one file, which turns auto-merge off and leaves the merge to you. A tree GitHub cuts short (a very large repo) cannot
be checked and fails the same way. A gate review's result counts only when its own review session wrote it
(src/reviewAuthor.ts), and a review from before Bulbboard kept who started it counts as no gate. The required checks
are the repo's: Bulbboard reads that there is at least one, and never changes them. Every step is a line of
`auto-merge.jsonl` and `server.log`; turning the setting off turns auto-merge off, in the background, on every pull
request Bulbboard turned it on for.

### Ask, deny, and what the hook cannot see

The hook gives one of three answers (src/outwardCommand.ts, `checkCommand`):

- **Ask** (read-only: deny): it found a push, a merge or a pull request in a form it knows, every form listed
  above. You decide. When the same command also holds a part it cannot read, the prompt says so.
- **Deny, back to the worker**: it cannot read the command, so it cannot tell. You are not asked. The worker gets
  what it could not read and how to write the command so the hook can: each program named as written, never in
  a variable or `$(…)` (Bulbboard as `bulbboard` or by its literal node and script path), files changed with
  the Edit tool rather than by a script written and run in the same command, output to a literal file path,
  one program per command. The worker brief says the same. A push in the rewritten command then asks.
- **Deny, unchecked**: the check could not finish (its 4 s ran out, or the session's shell snapshots could not
  be read in full), or Bulbboard could not run at all. You are not asked: a question while you are away would
  hold the worker until you come back. The worker is told Bulbboard could not check the command, to run it
  again in a moment, and to stop and report it after 3 such refusals in a row; the worker brief says the same.
  The hook keeps no count (its fallback is a plain `echo`), so the worker does. A push in the command asks once
  it is checked.
- **Deny, for good**: the command starts a program outside the session or keeps one running after it, or
  writes Bulbboard's own files ([Only you](#only-you-the-layers-and-what-is-left) has the list). You are not
  asked, and no rewrite makes it pass: the worker is told what was refused and to do the task without it (a
  long run goes in the Bash tool's `run_in_background`, which keeps it under the session). This answer wins over
  the others, and it is looked for in the whole line first, so a push earlier in the line cannot turn it into a
  question to you. The same hook on a read-only worker refuses the same commands.

Deny never lets more through than ask did. A refused command does not run at all, where an asked one ran once
you said yes; every command the hook knows to be outward still asks; only commands it cannot read, or could
not check, moved from asking you to being refused. It reads on past a part it cannot read, so a push later in the same line still
asks instead of being refused.

What it cannot read: an open quote; a command name or git subcommand only known when it runs (`$(…) push`,
`$CMD status`, `git $op`, `xargs git`, `find -exec git {}`, `trap "$X" EXIT`, zsh's `$=B`, `$~B` and `$^B`);
`hash` with arguments (bash's `hash -p /usr/bin/git g`, zsh's `hash g=/usr/bin/git`, which give a program
another name), and a write to the shells' tables of commands, aliases or functions (zsh's `commands[g]=…`,
`aliases[…]`, `functions[g]='git push'`, bash's `BASH_CMDS[…]`, `BASH_ALIASES[…]`, also quoted, in `${…}`, as
the variable `set -A` or `read -A` fill, or through a name reference or zsh's `${(P)…}`); a variable name only
known when it runs, even in part, given to a command that sets the variables it names (`typeset -A "$T"`,
`printf -v "$T"`, `typeset BASH${T}=…`, zsh's `zstyle -a "$T"`; `export PATH="$HOME/bin"` names `PATH` in full
before anything only known when it runs, and is read); a `${ …; }` command, whose end
it finds by counting braces rather than as the shell does (a push read in it still asks); a git subcommand or gh command group it does not
know (either may be an alias or an extension); a shell fed from a pipe; a script it cannot open, or one past
256 KB (a compiled program of any size run by its path, Mach-O or ELF by its first bytes with a NUL in its first
line, runs as itself and is not read; given to a shell, `bash file` or `. file`, it is a script it cannot read); a script any
command of the same line may write (a redirect into it, `cp` or `mv` onto it, also through a link or in
another case on a Mac; any script after `tar`, `unzip`, `patch`, `curl`, `wget`, a `git checkout`,
`git reset`, `git bisect` or `git clone`; any shell script after a write to a path only known when it runs,
`> $LOG` or `cp x "$DIR"`); a variable or git key that brings in config, hooks or another transport, a
command-running key set to a value only known when it runs, an `ext::` remote, a git or gh after `HOME`,
`PATH` or `XDG_CONFIG_HOME` is set in the same line; commands nested deeper than it follows. A `gh api graphql`
query read from a file or a variable asks, as it may be a mutation.

A value set earlier in the same line is read where it is used: `B='/path/to/node'; $B /path/to/bulbboard.mjs
heavy-run -- npm test` is judged as the literal command, and so is `B=git; $B push` (it asks). Only when the
value is known (no `$(…)`, no variable only known when it runs, no glob or `~`), set in a command of its own
right before the use in the same shell (`;`, a new line or `&&`, with only such assignments between, not in the
background, a pipe, a subshell or before `else`, no function defined and no `${ …; }` in the line), sure to run (after the start of the line, `;`, a new line or
`&`, never after `&&` or `||`: an unset `$B` vanishes and the next word becomes the command), set once in the whole line, and nothing in the line sets
variables another way (`read`, `eval`, `source`, `trap`, `unset`, `export`, `declare`, `${B:=…}`, an alias
or function of your shell), and not a variable the shell keeps itself (`$_`, `$RANDOM`, `$PWD`). A value with
blanks is read the way the session's shell splits it. bash splits an unquoted `$B` at blanks: in a session whose
`SHELL` and every snapshot read name bash, it is read split. zsh does not, unless `SH_WORD_SPLIT` is set, and
the hook cannot be sure it sees that option: a zsh snapshot lists the session's options as `setopt` lines (seen
on 2026-11-26: `setopt nohashdirs`, `setopt login`), but it was not proven to list one set in `~/.zshenv`. So in
zsh, or a shell not known, an unquoted `$B` with blanks is read both ways: a push in either reading asks, and a
reading it cannot read is refused. The hook reads `SHELL` only; Claude Code was not seen to set another variable
naming the session's shell. What the brief asks for is the literal single program path, which reads the same in
every shell (`B='/path/to/node'; $B /path/to/bulbboard.mjs …`). An unquoted `$B` is not
put in at all where the line runs `set`, `setopt`, `unsetopt`, `emulate`, `shopt` or `options[…]` (however the
name is quoted), or where the session's snapshots set `IFS` or any option not on a short list known to leave
word splitting as it is; a quoted `"$B"` is one word whatever the splitting, and still is. In zsh,
`B='node x.mjs'; $B` runs a program named `node x.mjs`, which is not there, unless the words are split:
refused. With `IFS` set it is not put in. Anything else stays a value only known when it runs, and is refused.

A command's own redirect that empties a file (`>`, `&>`)
does not make its own script written (the shell opens it before the command runs, so the script is then
empty); one that adds to it (`>>`, `<>`) does, as a shell reads a script while it runs. A second command run
inside the same one (`find … -exec curl -o x.sh u \; -exec ./x.sh \;`, `git bisect run ./x.sh`, a shell that
reads `BASH_ENV`) runs after the first one's words may have written, so every write of that command counts
for it. A script `git bisect run` runs is always refused, whatever it holds now: bisect checks out other
commits first, so the script it runs is not the one read here. A program bisect runs by name
(`git bisect run git push`) is read as any other and asks. And a write to a path
only known when it runs is not taken to turn a program into a shell script: a compiled program or a node or
python file run by its path (Bulbboard's own CLI, `~/.local/bin/bulbboard`, among them) still runs as
itself after `npm test > $LOG`. A program a command of the line names (`cp x ./tool; ./tool`) or one after
`curl` or `tar` is still refused. When the hook itself fails it does not let the command through, and does not
ask you: an error or input it cannot read refuses the command back to the worker (Deny, unchecked, above); the
check looks at the time as it reads the snapshot and the command and gives that answer once 4 s have passed;
when Bulbboard cannot start at all, the hook's command line prints that answer itself (`… || echo '<deny>'`);
and a hook that has not answered after 6 s is stopped by Claude Code,
which then blocks the call (`onFailure: "block"`). `bulbboard checkup` times the check on `git status` (95 to
110 ms per call on a 2026 Mac, node start included). A hook "ask" holds over allow rules of your own settings (checked on a live session,
docs/claude-dependencies.md). A hook "deny" refuses the call with its reason as the tool result, which the
worker reads. The cost of leaning that way: a line like `echo git push` asks too, and a git alias you use for
ordinary work, or a command name in a variable, comes back to the worker to be written out.

What it does not hold:

- What a worker does in a file it writes itself and runs, other than a shell script it runs directly: a
  test, a node or python script, a Makefile or an npm script, a git hook it installs (`core.hooksPath`),
  a compiled program, a git config file or git hook it edits or writes in any way (`.git/config` with a
  `core.editor`, `~/.gitconfig`, a file in `.git/hooks/`, by a file tool or a shell redirect), or a
  file placed earlier by another tool call and run later. For the code of an interpreter it only looks for the
  words of an outward command, so code that builds them from pieces, or reads them from a file, passes. A shell script that
  builds the command from pieces it computes is held only as far as those pieces are names only known when
  it runs.
- Other programs that reach a remote: `curl` or `wget` to the GitHub API, `ssh`, `rsync`, a git credential of
  another tool. The rules are about git and gh, which hold your credentials for the repo.
- Changes to branches that stay on the machine are held apart, by the same hook but on their effect:
  [Branches and Claude Code's configuration](#branches-and-claude-codes-configuration).
- A wrapper Bulbboard does not know, in front of a git alias (`some-wrapper git p`): git, gh and shells
  named after an unknown command are still read for push, merge and pull request, but not for an alias.
- A session started without a task, or taken over from a terminal: it gets none of this. A worker that was
  running before Bulbboard was updated keeps the settings it started with until it is resumed or restarted.
- An alias of the session's shell used in its first shell command, before Claude Code has made the session's
  snapshot: the hook then reads the snapshots of other sessions, made from the same shell setup, and holds
  the alias only if one of them has it.
- A program turned into a shell script in the same line by a write to a path only known when it runs (`printf
  … > "$P"; /path/of/a/program` with `P` that program's path): the hook reads the program as it is.
- A variable your shell setup makes read-only or sets in a trap it installs at start: `B=ls; $B …` is read as
  `ls` though such a setup could keep another value. A line that calls an alias or a function of your shell is
  not read that way (an alias may end in `&&`, a function may set the variable). A function's body counts only
  for what it plainly does.
- A Claude Code mod: see Mods, below.

### Branches and Claude Code's configuration

A worker moves no branch but its own, and never writes Claude Code's configuration. Both are refused
back to the worker with the reason; you are not asked.

- **Claude Code's configuration.** The worker's hooks (`anchor --protect` on Edit and Write, `anchor --outward`
  on shell commands) refuse a write to Claude Code's whole configuration folder (`$CLAUDE_CONFIG_DIR`, else
  `~/.claude`, and `~/.claude` too when the two differ: its settings, `CLAUDE.md`, memory, skills, plugins,
  `dev-mods`), to its global config file (`.claude.json` there, else `~/.claude.json`, which holds folder trust),
  and, in the working tree the session is in and in the main checkout of a linked worktree, to
  `.claude/skills/**`, `.claude/plugins/**`, `.claude/agents/**`, `.claude/commands/**`, `.claude/settings.json`,
  `.claude/settings.local.json` and `.mcp.json` (project settings can add hooks, per Claude Code's settings docs;
  agents, commands and MCP servers load in every session there). The repo's git folder is held the same way: its
  branches (`refs/heads`, `packed-refs`), `HEAD`, hooks and config, and a linked worktree's `.git` file. The only
  exceptions are named: the worker's own job tmp folder (`$CLAUDE_JOB_DIR/tmp`) and the findings folder, where
  workers park findings (the bulbboard-park-finding skill); the second is the Findings folder setting, which a hook command
  names, and a hook command that does not (a worker started before it did) reads from `settings.json` in the data
  folder. An exception is never followed through a link: it counts only
  while every part of its path inside Claude Code's folder is a real folder, and a write counts by where it really
  lands, so a findings folder turned into a link opens nothing. Making, moving or removing an exception folder
  itself is refused, and a link's relative source is read from the link's own folder. Nothing is moved, copied,
  linked or unpacked into an exception folder by the shell, whatever it is when the line is checked: a link or a
  folder put there could carry a later write out of it, in the same line or a later line of a script. A file is
  written there (a redirect, `tee`, the Write tool), never moved in. No flag
  lets a worker write there; changes to Claude Code's configuration are yours, as guardrails are. As a second
  layer, every worker's settings deny the `plugin-authoring` skill (`Skill(plugin-authoring)`).
- **Branches.** A git command that may move a branch (`reset`, `commit`, `cherry-pick`, `revert`, `am`,
  `rebase`, `update-ref`, `branch -f/-d/-D/-m/-M/-c/-C`, `checkout -B`, `switch -C`, `worktree add -B`, a
  `fetch` into a local branch, `symbolic-ref` of a branch; `rebase --update-refs`, `update-ref --stdin`,
  `filter-branch` and `replay` always) is refused when it moves any branch other than the worker's own: in the
  repo of its own branch, in the repo of the worktree it works in, and in every repo Bulbboard knows (the server
  keeps their git folders in `known-repos.json` in the data folder), where it has no branch of its own at all. This
  is the start record: before a worker runs, its start keeps the repo it starts in and the branches that repo has,
  in `worker-kinds.json` beside its kind. Its own branch is then the branch of the linked worktree the server first
  sees it work in (within a few seconds), if that is a branch of that repo it did not have at the start; it is kept
  and never changed. A worker enters its worktree after it starts, so that branch is one it made. Until it is kept,
  every branch move is refused (making a new branch is none); with no record of the session, too. A branch checked
  out in another worktree too is never taken as a worker's own, nor one that is not plain ASCII or that matches
  main, master, the default branch, a branch of the repo or another worker's own but for case: on a file system
  that does not tell cases apart git can read one such name for another. A worker started before this was recorded keeps
  the earlier rule: the branch of the linked worktree Claude Code names as its folder. The default branch follows sync-main's rule
  (origin/HEAD, else the one local branch of main and master); when it cannot be told, every branch move in that
  repo is refused, and main, master and the default branch are never a worker's own, so moving origin/HEAD does
  not help. `git -C` of a path only known when it runs, `--git-dir`, `--work-tree` and `GIT_DIR` and its kin
  set in the line make the repo unknown, and the move is refused. A scratch repo the worker made outside every
  repo Bulbboard knows is not held. Git runs only for a command that may move a branch, once (`git for-each-ref`, for the default
  branch), well inside the hook's 4 s.
- **A layer outside the session** (src/configWatch.ts). At every start and resume of a worker, the server
  compares what Claude Code would load, the mods (src/mods.ts, the worker's worktree included) and a hash of
  Claude Code's files (`settings.json`, `settings.local.json`, `CLAUDE.md`, `plugins/installed_plugins.json`,
  `plugins/known_marketplaces.json`, the content of `skills`, `dev-mods`, `agents` and `commands`; in each tree `.claude/settings*.json`, `.mcp.json` and
  the content of `.claude/skills`, `plugins`, `agents` and `commands`; the repo's git hooks, and in its git config
  only the keys git runs as a command or that bring in more config, hooks or transports, the same lists the shell
  hook follows, so a branch's tracking or a remote's address changes nothing), with what you last saw, kept in
  `config-seen.json` in the data folder. A folder counts by the path and content of each file, a link by its
  target and what that holds; a folder of more than 10,000 files always counts as changed for the workers it is
  theirs (in Claude Code's own folder, or in their repo), named on Health, so they are held at every start and
  resume until the folder is smaller; in another repo it counts as any other folder. A
  linked worktree's files are kept under its own path (what Claude Code loads there) and its main checkout's under
  the main checkout's, so one key never has two readings: a gitignored `settings.local.json` that only the main
  checkout has is no change in either. A worktree seen for the first time is taken as its main checkout holds it
  (one that holds a setting or a mod the main checkout does not is a change; one that lacks a file is not), and so
  is a repo. A file or folder that cannot be read (not one that is not there) is left out of the comparison (what you last saw of it stays, so a real change shows at the next check that can
  read it) and never shown as removed; `server.log` names each such key with its error code, one `[config]` line
  per check. One unreadable entry inside a watched folder (a file at mode 000, a link that loops) never hides the rest
  of it: it is recorded in the folder's hash as an entry of its own, so it shows once when it appears and every real
  change next to it still shows. A `git config` that does not answer in time is asked again once with a longer limit;
  if it still does not, the start waits on Health with that cause. Claude Code's own skill sync books
  (`.last-complete-round`, and `lastUpdated` in `skills/synced/<id>/manifest.json`) are left out of the skills folder's
  hash. With each hash the record keeps a copy of the file (JSON with every secret replaced by its SHA-256, compared whole and
  shown cut to 12 characters:
  values under `env` and `headers`, a key that names a token, password, credential or cookie, a URL's user and
  query, and in an `args` list the value of a flag that names one (`--api-key x`, `--token=x`) and a `Bearer x`; at most 256 KB; for the git config only the keys counted) or the paths and hashes of a folder's files,
  made from the same bytes as the hash (src/configCopy.ts). A change Claude Code makes by itself passes without a
  hold; `server.log` names it in a `[config]` line with what it was, and Health lists the last 10 since the server
  started, newest first, on a quiet tile (Claude Code changed its own configuration: no count, no lamp, no button)
  with each one's time, file and What changed folded: `model` and each model's `effortLevel` in
  `modelSettings` of its own `settings.json` (a model switch; any other key there holds), plain files of a skill already under `skills/synced/<id>/`, or of
  that folder itself (the account's skill sync updating what it had; a new skill or a new folder there, a link, an
  unreadable entry or a loop still holds), a marketplace's `lastUpdated` in `known_marketplaces.json`, and an update of a plugin already installed from
  `claude-plugins-official` (its version, commit and times, and an install path that is that plugin's version folder
  in `plugins/cache/claude-plugins-official/`). Anything else in the same change holds it all: a hook, a permission,
  `env`, `statusLine`, an enabled plugin, a marketplace (`extraKnownMarketplaces`, or a source in
  `known_marketplaces.json`), a plugin newly installed or from another marketplace, `CLAUDE.md`, a skill outside
  `synced/` or new under it, a mod. The trade-off: a program that rewrites the files of a skill already synced, or
  edits an official plugin's version, passes this layer as the sync or the update would (and shows on the quiet tile); the worker's hooks still refuse such writes
  by its own tools. A change with no earlier copy to compare (a record from before copies were kept) holds and says
  so; an unchanged file only gets its copy. A mod only one worktree holds is gone for a session that reads that worktree, and not for
  one that does not; what the record kept for a worktree that no longer exists is dropped when it is saved. The very first reading is taken as seen;
  after workers have run, a `config-seen.json` that is missing or cannot be read counts as a change of everything
  (with the hold on, Health asks you once). Everything below about holding, "holds" above included, applies only
  with the setting Hold worker starts after a change to Claude Code's configuration until I look (Settings,
  Sessions Bulbboard starts), which is **off by default**. Off, a change holds no worker: what is there now becomes
  what you saw at once, `server.log` names it in a `[config]` line, and Health lists the last 10 since the server
  started, newest first, on a quiet tile (Changes to Claude Code's configuration: no count, no lamp, no button) with
  each one's time, the worker whose start or resume found it, how it became seen and What changed folded. **The
  accepted risk of that default:** a program a worker runs that its hooks do not follow (a script, a test, a git
  hook) can change what later sessions load, and the next workers start with it; you see it on Health afterwards,
  not before. The worker's own tools still cannot write there (the hooks above), and every change still shows. A
  check that could not run never passes silently: `server.log` names it in a `[config]` line and, with the hold
  off, Health lists it on the same tile (with the hold on the start is refused with it). With
  the hold on, a change shows on Health, with the changes in its
  tooltip and, folded under What changed, each file's lines gone and new (secrets hidden as above) or a folder's
  files added, removed and changed, and no worker is started or resumed until you press I have seen it there, or the
  orchestrator relays your yes from the chat (`bulbboard config ack --reply ... --shown ...`), checked as a decision's
  reply is: `--shown` is whole sentences of the orchestrator's last message before your reply, that message as
  Bulbboard finds it in the orchestrator's transcript names every line of the change word for word (looked for there,
  not in `--shown`, which is matched on letters alone), that message was written after the change last changed (a
  file that changes again after it shows the same line, so the message's own time is what tells), and your reply is a
  plain yes and your first message after it. A worker, the CLI outside any session, a
  reply that is not yours or not to a message that named the change, and one to a message from before the change, or
  from before the file changed again, are refused, and nothing changes. **What a yes in the chat vouches for:** a line
  names a file and whether it changed, was added or was removed, not what changed in it. Your yes vouches for those
  files; what changed in each is on Health, under What changed, and the answer to `config ack` says so. An
  orchestrator that describes a change as harmless can get a yes to that description; look at Health when it matters.
  This applies only with the hold on. Every acknowledgement, on Health or in the chat (with your words, scrubbed of anything like a
  secret, and when you typed them), and every change that was not held, is one `[config]` line in `server.log`.
  Turning the setting off releases a change that waits. The start
  or resume is refused with the reason, to whoever asked for it. What you acknowledge is what Health showed, and a
  change made after that shows at the next check. Only workers are held: the orchestrator, reviews and your own
  sessions load such a change as Claude Code finds it. A change you made yourself (a setting in `/config`,
  `bulbboard setup`, a plugin you install) shows the same way, once. Not compared: `.claude.json`, which Claude Code
  rewrites at every start (its writes by a worker's own tools are refused), and what a repo's own `CLAUDE.md` says.

**The shell hook catches the common cases and is not a boundary.** It reads shell commands; it does not follow
what a program does once it runs. A python or node script, a test, a Makefile or a git hook can write
`~/.claude/settings.json`, a mod, or a branch's ref with no refusal: the comparison at the next start or resume of
a worker holds the first two (not the sessions it does not hold), nothing holds the third but your review of the branch. A `git checkout <commit> -- .` that restores a
`.claude` file from history is not refused either (a path it names in a `.claude` or `.git` folder is). A
worker that was running before this was installed gets the Skill deny and the new hook commands only at its
next start or resume.

### Mods

A mod is a Claude Code plugin with a JavaScript or TypeScript hooks module that runs inside Claude Code
itself. By the Claude Code docs (permissions, "Precedence among rules, hooks and mods"; plugins/mods/events),
a mod that answers a tool call without passing it on keeps the `PreToolUse` hooks of settings files from
running, those given with `--settings` included, and a mod can approve a call such a hook held and skip the
prompt of an ask rule; it can also rewrite what Claude Code reads from its settings files (from 2.1.304). The
worker guard above is exactly such hooks and ask rules, so a mod installed on this machine can switch it off,
and a worker could then push, merge or open a pull request without asking. It is a mod you installed (or one a
repo carries in its `.claude/skills`, or one a session wrote and turned on), so Bulbboard does not block mods:
it finds them and warns.

- `bulbboard checkup` and Health list every mod they find (src/mods.ts) in the places Claude Code loads them
  from: installed plugins (less the ones your user settings turn off), `CLAUDE_CODE_PLUGIN_DIRS`, the skills
  folders (`~/.claude/skills`, a known repo's `.claude/skills`) and `~/.claude/dev-mods`, with what to do:
  turn off a mod you do not need with `/plugin`, and read what one hooks with `claude plugin validate <folder>`.
- The mods built into Claude Code (AGENTS.md, diff, easel and others) live inside it, not on disk, and are
  not counted.
- Managed settings (`managed-settings.json`, `managed-settings.d/`, a `managed-mcp.json`) or a login to a
  Team or Enterprise organization make Claude Code load its built-in guard, which, by the docs, keeps a mod
  from approving past hooks and rules. The checkup says when it sees managed settings; it does not check the
  login, and it does not read server-managed settings.
- What it does not see: a mod loaded by a `--plugin-dir` flag of a session Bulbboard did not start, a
  project-scope plugin enabled only in a repo's own settings (it is listed, as installed, but whether that repo
  turns it on is not read), and a plugin in a skills folder of a repo Bulbboard does not know.

## What a request can ask for

A request that holds the token still asks for a fixed set of things. Actions accept only repos and
sessions Bulbboard listed itself, plain session names (no path, no option), known models and effort
levels, and an allow-list of fleet commands; no request runs an arbitrary command. The page has a Content
Security Policy (scripts from this server only) and builds its DOM with `textContent`, so text from a
session, a repo or a review is never read as markup.

**Restart signals only a session's own processes.** Restart (`sessions.restart`, the page only, for a
session that outlived the login: [mac-app.md](mac-app.md#after-a-logout-or-a-crash)) first asks Claude
Code to stop the session. Only when that fails, or the process does not end, does Bulbboard send SIGTERM
itself, to the pids `signalTargets` in `src/outlived.ts` names from a process table read right then
(`ownProcesses`, `ps` and `who` in the C locale): the session's claude process when it is this user's, a
`claude` command, no newer than the session, and named for this session id by Claude Code's
`~/.claude/sessions/<pid>.json`; then its parent when that is this user's `claude bg-pty-host`, no newer
than the claude process, hosting no other claude process. The session's start time comes from `claude
agents`, else from when that session file was made; when neither is known nothing is signalled, since a
reused pid could not be told apart. When `claude stop` ends the claude process but leaves its pty host,
the host seen before the stop is ended only when it is still the same process (same pid and start time,
`leftBehind`) and passes the same checks. Never pid 1, the live daemon or Bulbboard, never a process the
session started (a shell, a test run), never SIGKILL. When any check fails nothing is signalled, and the
session is resumed only once the claude process and its pty host both ended. What the session started is
left to the leftover clean-up below, once the session ended.

**Bulbboard ends what ended sessions left running, and only that.** `src/leftovers.ts` decides which
processes, with pure functions, from a process table read right then (`ps` in the C locale) and, for the
processes under pid 1, their environments (`ps -E`; macOS shows none for its own programs such as `zsh`,
`sh` and `lockf`, which are traced by their command line instead):

- After Bulbboard stopped or replaced a session (stop, stop all, remove, model switch, restart, take over;
  `afterStop`): the tree under the session's claude process is read right before the stop; once that
  process ended, each process of the tree that still runs as the same process (pid, owner and start time,
  `leftAfterStop`), with what runs under it now. Nothing while the claude process still runs, or when
  the stop failed.
- When Bulbboard wakes a stopped session (wake, or a model switch of a stopped one; `beforeWake`): the
  trees the check below would end, only those traced to that session's short id or session id.
- On server start and every 5 minutes (`planSweep`): a tree whose root is under pid 1 and traces to a
  session no longer alive: `~/.claude/jobs/<id>` in its command line, `CLAUDE_JOB_DIR` or
  `CLAUDE_CODE_SESSION_ID` in its environment, or a Bash tool shell (`zsh -c source
  ~/.claude/shell-snapshots/<file> …`), which Claude Code runs as a child of the claude process that made
  that snapshot, so one under pid 1 lost its claude process. Alive means on `claude agents` as live, or
  named by a `~/.claude/sessions/<pid>.json` of a running claude process, by short id or session id,
  never by name. A session id from an environment (or a heavy-run's) is a trace only when it is a session
  of this Claude Code folder (`knownSessions`): on `claude agents` live or not, in a session file, behind
  a shell snapshot seen while it ran, or with a transcript `~/.claude/projects/<folder>/<id>.jsonl`. The
  process table is the whole Mac's: a Bulbboard with another home (each one a test starts, with a
  made-up session list) would else take every real session for ended. Only the root's own trace makes a
  tree a target: a process deeper in a tree never does.
  Nothing before the first session list.

Never signalled, each guard with a test that fails without it (`test/leftovers.test.ts`): Bulbboard, what
runs above it and what runs under it; any process traced to a live session, nor any tree with one in it
(the orchestrator's included); a Bash tool shell whose snapshot a running claude process still uses, or
whose session is alive by what Bulbboard saw while it ran; any `claude` process (the background service,
pty hosts and sessions) nor a tree with one in it; another user's process, nor a tree with one in it;
anything traced to no session. SIGTERM goes, parents first, to each process of the tree that still runs
as the same process (pid, start time and owner, from a table read right before: a check ends its trees
one after another, each with its grace, and a pid may be taken meanwhile); after 5 seconds SIGKILL only
to those still running as the same process (from a table read then). When the table cannot be read,
nothing is signalled. Each clean-up is logged (`[leftovers]` in `server.log`, `leftovers.json` in the data
folder, written 0600: pids, commands with the home folder as `~` and secrets taken out by `scrub()` as in
findings, the session, the reason) and listed on Health, as information, behind the page's token like the
rest of the state. A clean-up that fails is logged and its error shown there.

## Deleting agents and skills

The Agents section can delete an agent or skill of yours (`agents.remove`, `src/agentRemoval.ts`), and
undo that while Bulbboard runs (`agents.restore`). Both are page-only, as above: a session, cooperating
or steered by text in a repo, cannot ask for them through the CLI. The lines it holds besides:

- **No path from the request.** The page sends the id the matrix gave a definition (a hash of its kind,
  type and file). The server reads the agents and skills folders again and looks the id up in that fresh
  list; an id it did not list, or anything that is not a 16-character hex id (a path, say), is refused.
- **What may go is decided by where the file is, never by what it says** (`src/agentOrigin.ts`), after
  links: Claude Code's built-in agents have no file and are never deleted; anything in a plugin's folder,
  or a link into one, belongs to the plugin and is never deleted on its own (the page shows Claude Code's
  `claude plugin disable|uninstall` command to run yourself; Bulbboard runs none); anything in
  Bulbboard's own clone (the review roles) is refused, since an update would put it back; your own review
  roles are refused too. A slash command of yours or of a repo (`.claude/commands/<name>.md`, a plugin's
  stays the plugin's) is deleted like an agent file, with the same rules; the confirmation names the command.
  That a file in a repo is tracked by git
  is no reason to refuse (the move shows as a deleted file there, which Undo or `git restore` undoes); the
  confirmation says so. A skill Bulbboard ships (a folder of `skills/` in the package, where setup copies it
  in `~/.claude/skills`, no link) is never deleted: `agents.remove` refuses it, since setup would copy it back.
  It is **turned off** instead (`agents.turnOff`, `agents.turnOn`, page-only like the rest): the name goes
  into `turnedOffSkills` in `settings.json` first, then the folder moves into the archive by the same
  checks as a delete, with no Undo; a failed move puts the setting back. Turning on writes the setting first and
  copies the package's skill beside `~/.claude/skills/<name>` under a name sessions skip, claims the place with
  `mkdir` (so it never copies over anything there) and renames the copy onto it; a failed copy puts the setting
  back. Setup, updates and Health read the setting straight from the file and leave a turned-off skill out. Review
  roles cannot be turned off (reviews read them by id from the package).
- **Hiding is no delete.** `agents.hide` and `agents.unhide` are page-only too and touch no definition: they
  keep names (at most 500 per kind, one word of at most 100 characters) in `hidden-agents.json`. The server
  hides a name only when its own fresh read lists no definition for it, so a hide never covers a real agent
  or skill.
- **Only out of three kinds of folder**: `~/.claude/agents`, `~/.claude/skills`, `~/.claude/commands`, and a
  scanned repo's `.claude/agents`, `.claude/skills` and `.claude/commands`. The file (an agent, a command) or folder (a skill) must sit right in one of
  them. It is refused when it is a link, when that folder or its `.claude` is a link, or when it is no
  longer a file or folder of the kind listed. The disk is asked again right before the move, so a link put
  there after the page listed it is refused too. That is a check, not a guarantee: a link put in its place
  in the instant between that check and the move goes into the archive itself, as a link, and what it
  points to stays where it is. Moves run one at a time.
- **Never `rm`.** It is a `rename` into `~/.config/bulbboard/archive/agents-and-skills/<time>-<kind>-<name>-<random>/`
  (folder mode 700), with a `restore.json` beside it saying where it came from. That note is written first,
  as a new file; when it cannot be written, nothing moves. `rename` moves a link as a link and never
  follows it. A repo on another disk than the archive is refused (`EXDEV`) rather than copied and erased.
- **Undo never replaces anything.** It works by a random id the server gave for that move, only while it
  runs. It puts an agent file back with `link()` and a skill folder with `mkdir()` and then a `rename` into
  that empty folder of its own: `link()` and `mkdir()` fail at once when anything holds the old name, even
  something put there after every check, and the `rename` fails when anything was put inside that folder
  meanwhile. It stays in the archive then. That the folder it goes back into and its `.claude` are still
  real folders, no links, is a check right before, not a guarantee, like the one before a delete. After
  Undo it removes only its own `restore.json` and the emptied archive folder. Everything else stays in the
  archive until you remove it yourself.

What it does not stop: like every page-only action, a program that runs as you can send the request with
the token and the page's Origin. It can then archive what the page could, by id, and no more; it could
equally `mv` the files itself.

## Folder trust

Claude Code starts a session in a folder only once that folder is trusted: its trust prompt sets
`projects[<folder>].hasTrustDialogAccepted` in `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json` when
that is set). Trust is a real grant: Claude Code then runs that folder's own `.claude` settings, hooks and
MCP servers (`.mcp.json`) without asking, which is code from the folder running as you. Bulbboard can set
that field for you (`src/trust.ts`, Health > Folder trust, and a Calls for you entry when a start was refused
as untrusted), so who may set it is drawn tightly.

**How Claude Code 2.1.325 decides**, as read from its binary and checked against a throwaway config
(`CLAUDE_CONFIG_DIR` and a scratch `HOME`; never the real `~/.claude.json`). Bulbboard's view
(`trustOf`) follows the same rules:

- The folder is resolved to its real path (links followed, NFC). Inside a git repo the entry that counts is
  the repo's main checkout: a trusted repo covers its subfolders and every worktree of it, also one outside
  the repo or under `.claude/worktrees/`.
- Otherwise Claude Code walks up the parents, and a trusted parent covers the folder. Inside a git repo
  that walk stops at the repo's top: **a trusted parent never covers a git repo** below it. So the page
  offers no "trust the whole folder" for a repo root; "Trust all" writes one entry per repo.
- An entry for the home folder covers the home folder and plain folders under it, never a repo. Claude
  Code itself never records the home folder's trust from its prompt (it holds one session only).
  Bulbboard never writes an entry for the home folder, any folder above it, or `/`.
- An explicit `false` on a parent does not take away a child's own `true`.

**Who can grant it.**

- **Only a click on the page.** `trust.grant` is page-only (refused to the CLI, so to every session and the
  orchestrator using it), and refused to any request that carries a session id (`x-bulbboard-session`),
  which the page never sends. The page says what trust means and asks once before it sends anything.
- **Only folders the page lists**: the scanned repos, the orchestrator's folder, the reviews folder, and a
  folder where Claude Code refused a start Bulbboard made. Anything else (another path, the home folder, a
  parent, `/`) is refused as not found. The request names a folder; the entry written is worked out again
  from the disk (real path, repo main checkout), never taken from the request. A listed folder that leads
  to the home folder or above it is refused.
- **`setup`** trusts Bulbboard's own two folders (orchestrator and reviews) and nothing else,
  and only from a terminal of your own: run inside a Claude Code session they trust nothing and say to use
  the page. They write nothing when `~/.claude.json` is not there yet (run `claude` once first).
- The orchestrator's brief says only you can trust a folder, with that button, and that it must never
  change `~/.claude.json` itself or ask a worker to.

**How it is written.** Live Claude Code sessions rewrite `~/.claude.json` all the time (here about every
11 s with nine sessions), each reading it fresh right before its own save. Bulbboard:

1. takes Claude Code's own lock (`~/.claude.json.lock`, a folder) when it is free, waiting up to 2 s; it
   never removes a lock it did not make;
2. reads the file right before writing, changes only `hasTrustDialogAccepted` for the folders asked
   (adding `{hasTrustDialogAccepted: true}` when the folder has no entry), and writes it in Claude Code's
   own format (two-space JSON), so every other key keeps its value and order; a file that would not come
   back the same from parsing and writing it as JSON (a number above 2^53, one spelled `1.0`) is refused
   and left alone, with the advice to use Claude Code's own prompt, which is the round trip Claude Code
   itself makes;
3. keeps the file as it was in `~/.config/bulbboard/trust-backups/` (folder mode 700, file mode 600, the
   last 10), since it holds account details and MCP server settings;
4. writes a temporary file beside it with the same mode, fsyncs it, checks that the file was not replaced
   meanwhile (inode, size, mtime) and renames it over the file, with nothing awaited between that check and
   the rename; a change in between starts the round again;
5. reads the file again 0.4 s later and writes again (up to 6 rounds) when a session's save took the entry
   away.

What it does not stop: Claude Code does not always take its lock, so a session's rename in the instant
between Bulbboard's check and its own rename (well under a millisecond) is lost. With a write about every
11 s that is about one click in 20,000, and what is lost is that session's own update (its counters, a
project's last-session figures), not the trust. A session that saves in the 0.4 s after the write and drops the entry
is caught by step 5. One that read the file before the write and saves only after that check (held up for
longer than 0.4 s between its read and its rename, as a busy machine can hold a process) drops the entry for
good, and the click reported success: the folder then shows as untrusted again, its next start is refused
and listed under Calls for you, and Trust can be clicked again. No check closes that without a lock both
writers take. To take trust back, set the field to `false` in `~/.claude.json` (the confirmation says so).

Like every page-only action, a program that runs as you can send the request with the token and the page's
Origin, and the session-id check does not stop one that leaves the header out. It can then trust a folder
the page lists, and no other; it could equally edit `~/.claude.json` itself. Every grant is logged
(`[trust] … from the page`).

## Modules

A module ([docs/modules.md](modules.md)) runs in the page with the page's rights, page-only actions included. Any
program or session running as you that can write a file in `~/.config/bulbboard/modules` can put code
there; a session that only writes files, with no `curl`, could otherwise reach the page's rights that
way. So a module runs only after you approve its code, and that code is what you approve: approve only
code you know.

- A module runs only after you approved it in Settings › Modules. The server keeps the SHA-256 of each
  approved module's `module.json` and code file in `~/.config/bulbboard/module-approvals.json`, outside
  the modules folder. A module that is new, or whose manifest or code changed since you approved it,
  waits: the server sends no code for it, the Now strip says in the page's own words that a module waits
  for approval, and Settings › Modules shows its code's SHA-256 and when it changed, with Approve.
  Approve is page-only and sends the hashes the page showed, so what is approved is what you saw; a
  module that changed in between is refused.
- That is not a sandbox either: a program running as you can also write `module-approvals.json`, or send
  the page's Origin itself ([Where the lines are](#where-the-lines-are)). Approval makes a module that
  appears or changes visible and keeps it from running until you look; it does not keep out someone who
  can already write anything you can.
- Modules are read only from `~/.config/bulbboard/modules/<id>/`, never from the network, a repo or a
  path in a request. The id in a request must be a plain folder name, so no path climbs out.
- The modules folder and every folder above it, up to your home folder (up to `/` when the modules
  folder is outside it), must be a real folder (no link, checked with `lstat`), belong to the account
  Bulbboard runs as (above the modules folder, root's counts too), and be writable by no one else.
  Each module folder, `module.json` and the code file must be no link, yours, and writable by no one
  else. "Writable by no one else" means no group or other write bit and, on macOS, no ACL entry that
  lets anyone but you write (`chmod +a` can give that without changing the mode bits; `ls -le` shows it,
  and Bulbboard reads it the same way). Elsewhere a POSIX ACL shows in the group bits. The checks run
  again on the open file as the code is read, so a file swapped between the check and the read is not the
  one sent.
- Someone who can write a file in one of your repos (a pull request, a dependency) but not `~/.config`
  gets nothing: no repo path is ever read as a module, a link anywhere on the way into a repo is refused,
  and the page never runs module code from anywhere but that folder. Module fields on a task, which a
  session could also send, are data: the page draws them as text, and only the fields of a module you
  installed show.
- The code goes to the page only. With the token, `POST` and this server's Origin (so not the CLI, and
  not a session using it), the page gets a ticket: random, for one module and the hash of its approved
  code, good once and for 30 seconds. It then imports the code from this server's own address with that
  ticket. The Content-Security-Policy allows scripts from `'self'` only: no `blob:`, no `eval`, no other
  site.
- A module that hangs the page (a loop that never returns) can be kept out: open the page with
  `?modules=off` (Settings › Modules links to it), or start Bulbboard with `BULBBOARD_MODULES=off`.
- Settings › Modules says what a module can do, and lists each one with its folder, status, SHA-256 and
  when it changed. Nothing is installed from the page.
- A module's server part (`server` in `module.json`) runs in the server's own process, with your rights:
  it is approved with the rest (its SHA-256 is in the approval), and imported from the exact text that
  was checked and hashed (a `data:` URL), not from the file, so a file swapped after the check does not
  run. `BULBBOARD_MODULES=off` runs none. Its verbs are actions `<id>.<verb>`, under the same token and
  page-only rules as the core's; no module may take the name of a core command or action group.
- A module's section in the orchestrator's brief is fixed instructions, given while it sets up, and
  `data()`, which goes in a fence() as data of that module (it may carry what its own server or other
  people sent). A module cannot add or change its instructions after it set up.
- A running server part is checked again on each listing of the modules and every minute: once any of
  its files changed, its approval went or its folder was deleted, it is taken out with all it added
  (verbs, pollers, state, Calls-for-you items, brief section) and Settings › Modules says so. An ES module
  cannot be unloaded from a running process, so timers or connections it opened itself end only when
  Bulbboard restarts; to be rid of a server part completely, delete its folder and restart.
- A module reaches a server of its own only through the relay (`POST /api/modules/<id>/fetch`, page
  only; a session or the CLI is refused): to an origin the module lists in `connect` and you allowed in
  Settings › Modules (kept by the server), over https, never to an address on this machine or its
  network (checked after the lookup, and the connection is pinned to the address checked, against DNS
  rebinding), no redirect off the list, at most 1 MB and 10 seconds. Each call is logged without its
  query, headers or content (`module-calls.jsonl`). The page keeps `connect-src 'self'`. The relay binds
  what goes through Bulbboard; a server part could open a connection itself, so its approval is what
  counts.

## Updates

An update runs code from the network, so the page's **Update** takes it from one place only, and only
when you press it (`updates.apply` is page-only; a session can check for a release but not install one).
This is a clone's update; a copy installed by Homebrew or npm is [below](#homebrew-and-npm-installs-a-second-host):

- **Your clone's own `origin`**, never a URL from a request, another remote or a fork, and only over
  https, ssh or a local path. Over `git://`, `http://` or `ftp://` nothing authenticates the other end,
  so anyone on the network path could hand over another `main` and other tags; Bulbboard neither
  fetches nor updates then, and the dialog says to point `origin` elsewhere. git does not prompt in a
  terminal (`GIT_TERMINAL_PROMPT=0`), so a missing credential fails instead of waiting for a password
  nobody sees.
- **Release tags as origin has them now**: each fetch writes origin's `v*` tags into
  `refs/bulbboard/origin-tags` with `--prune --force`, so a tag deleted on origin stops being offered
  and a moved one is followed. Your own `refs/tags` are not used or changed. Tags are never moved by
  the release process: a fix is a new patch version.
- **A release tag on `origin`'s `main`**: named exactly `vX.Y.Z`, its commit reachable from
  `refs/remotes/origin/main`, and its `package.json` saying the same version. A tag someone pushed for a
  commit that only a fork or a branch has does not count; neither does a tag whose version disagrees.
  So whoever can publish an update is whoever can push to `main` of that repo. Releases pass the release
  gate first (the local one in docs/updates.md, before any push; CI then runs on the pushed commit), reach
  `main` by a pull request, and only
  then is the tag pushed (`npm run release` prints those steps; docs/release.md).
- **The commit that was checked**: the update moves to the commit the check verified, not to the tag
  name, and checks everything again first. On `main` it is a fast-forward (`git merge --ff-only`); a
  clone with uncommitted changes, on another branch, detached anywhere but at a release tag, or with
  commits the release lacks is refused, so nothing of yours is overwritten or merged. A release whose
  `engines.node` does not include the running Node is refused too, so a version that cannot start is
  not switched to.
- **The server runs nothing of the new version before its restart except `npm ci`**, and that only
  when the dependencies in `package-lock.json` changed. `npm ci` runs the install scripts of the new version's dependencies (Bulbboard
  has no `postinstall` of its own). Before the files switch, the
  server freezes the page files it sends, so until it restarts a browser gets the old page from memory,
  never the new `public/*.js`. The changelog is read with `git show` and shown as text. The
  `bulbboard` command and the status line script are not the server's: they run from the clone, so
  sessions use their new files as soon as the files switch, as after a `git pull`.
- **The way back is on disk**: before switching, the update writes `last-update.json` (from, to, both
  commits, the undo command) and logs the same line; `npm run rollback` reads it. Without that record
  the update does not start.
- The restart is `launchctl kickstart -k` of Bulbboard's own login item, and only when that item is the
  process that runs. Otherwise the page asks you to restart it.

If `origin` itself is compromised, so is the update, as with `git pull`. Changing `origin` to a fork
makes the fork's `main` the source; Bulbboard shows the URL it updates from in the update dialog.
`refs/remotes/origin/main` and the tag namespace are refs in your clone, which any program running as
you can set, like the files of the clone itself; that is not a way past what such a program can
already do.

### The restart onto a newer build by itself

**Restart to update** is page-only (`updates.restart`): a session cannot restart the server. The restart
by itself (Settings, Updates, **Restart onto a newer build**, on by default;
[docs/updates.md](updates.md#when-bulbboard-restarts-by-itself)) does not pass that gate, so it is kept from
becoming a way round it:

- **Only the server's own look at the disk arms it.** BuildWatch looks every minute and, after each look,
  asks whether the restart is due (`restartOntoNewer`). No action, route, hook or module server calls it, and
  `test/action-table.test.ts` fails if one does; **Check now** (`updates.check`, the one update action a
  session may call) and reading the state start nothing (`test/updates.test.ts`). A session cannot pick the
  moment, nor the build: it comes when the disk has been quiet for a minute and nothing would be cut off.
- **What it trusts: a newer build on disk that descends from what runs.** In a clone, a commit on disk with
  the running commit in its history (`git merge-base --is-ancestor`); without git (npm or Homebrew in place),
  a higher version in `package.json`. Another branch, an older commit, a lower version or an order nobody
  can tell never restarts by itself. That is not a review of the code: whatever lands on the checked-out
  branch of the folder Bulbboard runs from runs with the server's rights a minute or two later.
- **Not by who wrote the commit.** In a clone nearly every commit is a worker's, so a rule that refused a
  session's commit would switch the restart off for the people it is for. The protection is upstream: a worker
  cannot move the branch that folder has checked out by itself. Its merge or push asks you
  ([what leaves the machine from a worker](#what-leaves-the-machine-from-a-worker), `src/outwardCommand.ts`), and
  its edit or command that writes to Bulbboard's install is refused (`src/workerSettings.ts`, protectedPlaces; its
  own worktrees under `.claude/worktrees` excepted). So a newer build on that branch got there through your own
  release path: your merge, your release, your pull. A program that runs as you outside a session and writes
  there itself could already change the files the next restart, or the next login, runs.
- **It runs only as the login item**, saves the tabs first, restarts once per server, and logs why and
  onto which build. A build that did not start after such a restart is kept in `auto-restart.json` and never
  restarted onto by itself again. For a clone other people or programs commit to, turn the setting off.

### Homebrew and npm installs: a second host

A copy that came from Homebrew or npm has no clone and no `origin`, so it learns of a newer version from
the npm registry (a Homebrew install: from its tap first), and updates through the package manager that
installed it. What changes in the lines above, and what does not:

- **One new host, `registry.npmjs.org`, and for Homebrew one file on GitHub.** An npm install sends one
  `GET https://registry.npmjs.org/bulbboard/latest` every 6 hours (the same cadence and the same
  `cache/updates.json` as a clone's fetch), and when you press **Check now**. A Homebrew install asks
  instead for the formula brew installs from, `GET
  https://raw.githubusercontent.com/foxpixelhq/homebrew-tap/main/Formula/bulbboard.rb`, and only when its
  version is newer than the one that runs, `GET https://registry.npmjs.org/bulbboard/X.Y.Z` for that exact
  version: npm gets a version before the tap does, and brew can only install what the tap has. Each
  request is https only, to that host only (of `raw.githubusercontent.com` only that one address), with a
  single header, `Accept: application/json`: no `User-Agent`, no cookie, no token, no version, no install
  or machine id. npm, GitHub and anyone on the path see what any client of them shows: your IP address
  and the time (and, for the second request, which version the tap has, which is public). A redirect is
  not followed (it is an error), the answer is cut off at 512 KB, and each request has a 15 second
  deadline. There is no other host: the link to the release notes is built from the `repository` of the
  package.json that runs here, never from the answer. npx and an unknown kind of install use npm's
  request, to show the latest version and a link; a clone uses neither.
- **The formula is text, read for one thing.** Bulbboard reads its version (a `version "X.Y.Z"` line, else
  the `bulbboard-X.Y.Z.tgz` of its `url`), never runs or evaluates it, and offers that version only when it
  is a plain `X.Y.Z` above the one that runs and the registry's manifest of exactly that version passes the
  checks below. The formula cannot change the command, which never names a version for brew.
- **The answer is data, judged before it can be an offer.** Bulbboard reads four fields: `version`,
  `engines.node`, `bulbboard.claudeCode` and `bulbboard.lastSecurityFix`, and nothing in it is run, opened
  or linked. `lastSecurityFix` (written by `npm run release`: the newest version whose changelog section
  lists something under Security) only decides whether the update row says **Security**: it counts only as a
  plain `X.Y.Z` that is not above the manifest's own `version`, and is compared with the version that
  runs. Absent, malformed or above latest, it means "unknown" (the panel's words from before, never "no
  security fix"). The page is sent the mark, never the field's text; it cannot change the version
  offered, the Node check or the command, and a forged manifest can at most raise or hide an advisory
  mark, for the same registry answer that already decides which version is offered. It is not an
  offer, and the page says why, when the package name is not `bulbboard`; the version is not a plain
  `X.Y.Z` (no `1.0.0-rc.1`, no `v`, no build metadata); the version is lower than or equal to the one
  that runs; `engines.node` is missing, unreadable or does not include the Node that runs Bulbboard. A
  `claudeCode` that is not a plain version is ignored; one newer than the installed Claude Code is a
  warning on the page, never a reason to refuse.
- **Update opens a terminal tab with a command the server fixes**, as the sign-in tab does. The command
  is built in one place (`src/updateCommand.ts`) from the manager and the version the check verified:
  exactly `brew update && brew upgrade foxpixelhq/tap/bulbboard` (a fixed `/bin/sh -c` script whose brew is
  the full path given as `$0`, an argument, never text of the script: `brew update` first, because brew
  refreshes its taps only once a day and would otherwise not see the version the check read), or `npm
  install -g bulbboard@X.Y.Z --no-fund --no-audit`. `updates.apply` is page-only and takes one field, `version`, which has to equal the offered
  one; no other field of the request reaches the command, the binary, the folder or the environment.
  `terminals.open` refuses the kind `update` from any request. The binary is a full path: brew's under the
  prefix of this install, npm beside the node that runs Bulbboard, and an npm whose global prefix is not
  the one this copy lives in is refused instead of installing somewhere else. The tab runs as you, in your
  home folder, with that binary's folder first on `PATH`, and you can read its output and stop it with
  Ctrl+C. An npm whose prefix you cannot write to gets no button, only the `sudo` command as text:
  Bulbboard never runs `sudo`.
- **What you trust is what you trust when you run the command yourself.** `npm install -g` takes the
  tarball and the install scripts of its dependencies from the registry (Bulbboard has no `postinstall`),
  and `brew upgrade` runs the formula in `foxpixelhq/homebrew-tap`; Bulbboard adds no check of its own to
  either, and an attacker who controls the package or the tap controls the update, as with the clone's
  `origin`. The publishing side is the release gates: npm publishes only from the release job of
  `package.yml` on a `v*` tag (trusted publishing: no npm token anywhere), in the environment `npm`
  that only `v*` tags may deploy to, after CI's full run of the tag's commit on `main` passed; only an admin
  creates, moves or deletes a `v*` tag (the ruleset "release tags"); and a protected tap branch
  ([docs/release.md](release.md)). The release job checks the environment's policy and the ruleset before it
  publishes, and the tarball against the checksums written before the smoke install ran anything of the registry.
- **An accepted risk: the one factor of a publish is an admin's tag push.** Before, every npm publish needed the
  maintainer's 2FA code at a terminal. Now a `v*` tag pushed by an admin of the repository publishes, with no
  reviewer and no second factor of npm's (the environment `npm` has no required reviewers, by choice: the pushed tag
  is the decision). Whoever holds an admin's GitHub session or credentials can publish a version: a commit on `main`,
  green in CI's full run, and nothing else. What is still required: the commit is on `main` (so it passed the pull
  request ruleset of `main`), and every publish carries npm's provenance, which names the commit and the workflow
  run, so a version published this way can be traced. Once the first publish from CI went through, the package's
  npm setting "Require two-factor authentication and disallow tokens" closes the old path of a token.
- **The way back is on disk before the tab opens**: `last-update.json` holds from, to, the kind and the
  command that goes back (`npm i -g bulbboard@<previous>` for npm); Homebrew keeps no older versions, so for
  brew it says so and names the npm command. Without that record no tab opens. `npm run rollback` reads it
  and changes nothing for such a record: there are no commits to go back to.
- **A restart by itself, after an upgrade.** When the tab's command ends with exit code 0 and the files at
  the saved path really are the offered version, the tabs are saved and the login item is restarted
  (`launchctl kickstart -k`, as for a clone). The same restart follows when brew's upgrade removed the folder
  this server runs from (`root`) and the saved path (`opt/bulbboard`) already holds the new files: new terminals
  could not start without it. It happens once per server, never over an update that is running, and only
  where the saved path is another folder than `root` (npm replaces its files in place: no restart on a
  vanishing folder). With a newer version on disk and `root` still there, the lamp's panel offers **Restart to
  update**, as before. Without the login item the page says to start `bulbboard serve` again.
- **"Check for updates" off** (Settings, Server) stops every check that runs on its own, for both kinds;
  **Check now** still asks.

Only the latest `main` gets fixes.
