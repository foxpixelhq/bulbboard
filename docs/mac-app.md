# The Mac app

```sh
bulbboard app          # builds ~/Applications/Bulbboard.app with the Swift compiler from the command line tools
open ~/Applications/Bulbboard.app
bulbboard app --remove # takes it away again
```

`bulbboard` builds it when it is missing or was built from another `mac/Bulbboard.swift` (after an
update), then opens it; when it is current, `bulbboard` only brings it to the front
([install.md](install.md#what-bulbboard-does)). `bulbboard setup --yes` builds it too (the **Mac app**
step; `--no-app` leaves it out) and `setup --remove` removes it. Without the Xcode Command Line Tools
(told by `xcode-select -p`, never by running the stand-in `/usr/bin/swiftc`) the build is skipped with
the advice to run `xcode-select --install`, and `bulbboard` opens the page in your browser. Nothing is
downloaded. In a clone, `npm run app` builds `dist/Bulbboard.app` instead (the same script, `mac/build-app.sh`).

A window with the page, and a lamp on the menu bar; the program is about 350 KB. It shows the Bulbboard that is
already running (`npm start` or the login item), or starts one: through the LaunchAgent when Start at
login is on, so the server runs as the login item, otherwise as a process of its own. Before it first
sends the token, it checks that the listener on the port runs as you; the open window and the lamp keep
asking that port afterwards ([security model](security-model.md#where-the-lines-are)). Links to GitHub open in
your browser. It is built on your machine and signed only for it; giving it to others needs a Developer ID and notarisation.

While the server starts, and when it is not running or did not start, the window shows the page's own status
screen (the world map of the exchange, "One moment, please…"), not a line of plain text. It is
`public/loading.html` of the installed package, drawn by the same `status.js` and `exchange.js` as the page's
screen, handed to the window by the app itself under its own scheme (`bulbboard-app://`, which serves only the flat
files of `public/` and only to this window): no network and no server are needed, and WebKit does not run the page's
modules from `file://`. It follows reduced motion as the page does. The window changes over to the page when the
server answers. Without the package's files (the app does not know where Bulbboard is installed) the window says the
same words as plain text.

The lamp is the page's lamp component ([lamps.md](lamps.md)) at its small size, in the page's three looks and no
others ([The lamps](features.md#the-lamps)): rose with its ring apart from it when a session calls (waits for you, with
how many beside it), full while sessions work (with how many; one that waits on another session is "on hold" and does
not count, as on the page), and a dim face in its ring when nothing calls and nothing works. It does not pulse, by
decision: rose with a ring is enough. The word is in the tooltip and is the first line of the menu.

When no server answers the lamp is the same Quiet lamp, as the page's loading board is: no server is "nothing calls and
nothing works" as far as the lamp can tell, and a dashed ring was a fourth look. The tooltip and the first line of the
menu say it (**the server is not running**).

What is the page's and what is not. The geometry is the page's: a face of 12 points in a ring of 2, 16 points in all,
Calling's 1 point gap, all whole points, so the face and the ring are centred at 1x and at 2x; so are Calling's colours,
for a dark and a light menu bar. Working and Quiet are not drawn in the page's gold and plum but as **template ink**,
black and clear, which macOS tints for the bar (white on a dark one) and which follows the bar's appearance and the
highlight of a pressed item by itself; a template has only alpha, so Quiet's unlit face is the ink at a strength of
0.35 against the full ring (`TEMPLATE_UNLIT_FACE` in `scripts/lamp-tokens.ts` says where that number comes from). Calling
is the one look in colour, because a call must stay rose on every bar.

The numbers are not copies: the block `Lamp tokens` of `mac/Bulbboard.swift` is generated from `public/palette.css` and
`public/styles.css` (`node scripts/lamp-tokens.ts --write` after a change to a token; it is in that file and not a file of
its own because the app's build hash is the hash of that one file), and `test/menubar.test.ts` fails when it differs, and
draws the lamp through the app's own code and reads the pixels. `node scripts/lamp-render.ts <folder>` writes PNGs of the
three looks on a light and a dark bar at 2x and a sheet of them, enlarged.

Its menu lists who waits for you (a click opens the page on that session's terminal), **Restart to update** when the
files on disk are newer than the server, **Relaunch to use the new build** when the app on disk is newer than the one
that runs, **Open Bulbboard** and **Quit Bulbboard**. It asks every 12 seconds, through `GET /api/menubar`.

## A newer build of the app

The app remembers its executable's modification time from the moment it started. When the menu opens, and every
12 seconds with the timer it already has (a few `stat` calls, no extra polling), it looks at
`dist/Bulbboard.app` again. If the executable is newer, the menu shows **Relaunch to use the new build**. A build
that a build is still writing does not count: the executable, `Info.plist` and the code signature (written
last) must all exist and none may have changed for 5 seconds. Relaunch starts the new bundle once this process
has ended and quits this one without asking; the server is not stopped. The decision is made by the app alone
from file dates, so `GET /api/menubar` and the page do not carry it: the server cannot know which binary the app runs.

## An app older than the install

`Info.plist` of an app built here holds `BulbboardAppSource`, the SHA-256 of the `mac/Bulbboard.swift` it was
compiled from. The server compares it, about once a minute, with that file of the install it runs from
(for Homebrew the stable `opt` path). When they differ, or the app has no stamp because it was built
before, the exchange lamp's panel has a row **Rebuild the app**: it builds `~/Applications/Bulbboard.app` as `bulbboard app`
does, then asks you to quit the app and open it again. Only the app in `~/Applications` is looked at; a
`dist/Bulbboard.app` of a clone is yours to rebuild with `npm run app`.

## The bundle id

The app's bundle id is `com.bulbboard.app`. Its one source is `BUNDLE_ID` in `src/brand.ts`; `mac/build-app.sh` reads
it from there (from `lib/brand.js` in a package) into `Info.plist`. macOS keeps an app's login item, its settings and
its notification permission under that id.

## Notifications

With the app running, notifications come from Bulbboard, not from Script Editor: the server hands each one
to the app over a local socket ([security model](security-model.md#where-the-lines-are)), and the app posts it
with the system's notification centre (thread `com.bulbboard.app`). A click brings the app forward and opens
the page on the view that caused it: the session's terminal, the orchestrator, or **Calls for you** (for a pause
or a session that runs in another terminal). The first time, macOS asks whether Bulbboard may send
notifications; until you allow it, the server uses `osascript` as before. A notification that
`osascript` shows belongs to Script Editor: it carries Script Editor's icon, not Bulbboard's, and a click
on it opens Script Editor's empty Open panel. That is what you see without the app (or when it is not
running), and also when the app runs but macOS has not allowed it: the app then answers `no denied` or
`no undecided` over the socket, the server's log says so once, and Settings › You › Notifications › Send a test
says why that one came from Script Editor and what to allow. If macOS was never asked, the app asks when
the next notification arrives (once per run).

While the app runs, the server also asks it where macOS stands on its notifications, without sending one (a
second request over the socket, version 2: `{"v":2,"ask":"notifications"}`, answered `ok`, `no denied` or `no
undecided`; the app never asks macOS for the permission because of it). When they are denied, Health shows a
tile with **Open Notifications**, which opens System Settings at Notifications. An app built before this
request answers `no invalid`, which counts as "does not say", never as denied: **Rebuild the app** (`bulbboard
app`) to get the tile. Undecided shows no tile: macOS asks by itself.

## Closing and quitting

| You do | The window | The app | The server | Background sessions |
| --- | --- | --- | --- | --- |
| Close the window (red button, ⌘W) | closes; its page is unloaded, so nothing draws | stays on the menu bar, without a Dock icon | keeps running | keep running |
| Open Bulbboard (menu bar, or open the app again) | opens and loads the page | | | |
| Quit, then **Keep running in background** | | quits | keeps running: notifications go on, the page works in a browser | keep running |
| Quit, then **Stop everything** | | quits | stops: the login item through `launchctl bootout`, any other with SIGTERM, as Ctrl+C would | keep running |
| Log out (or the login ends: a WindowServer crash) | | quits without asking | stops with the login | keep running, without the login: see below |
| Shut down | | quits without asking | stops with the Mac | stop with the Mac |

Background sessions belong to Claude Code, not to Bulbboard, so no choice here stops them; stop them
on the page first if you want them gone. Terminal tabs attached to a background session come back when
the server starts again. A tab with a `claude` started in it (to trust a folder, say) ends with the
server; Quit says when one is open. Quit asks each time until you tick **Don't ask again**; the answer is
then kept in the app and can be changed back under Settings, Bulbboard app, When you quit the app.

## After a logout or a crash

Claude Code's background service (`claude daemon run`) detaches from whatever started it, so nothing ends
it when the console login ends: a logout, a fast user switch away, or a WindowServer crash, which ends
the login too. The service and its sessions run on with the old login's Mach bootstrap, which is gone.
In such a session (seen in an orchestrator on 2026-11-15):

- `pgrep` prints "sysmond service not found" ("Cannot get process list");
- copy and paste stop working in its terminal;
- `id -un` prints the uid (501) instead of your user name;
- git has no committer identity: "unable to auto-detect email address (got unknown@<host>.local)";
- tests that drive Chrome fail (96 unit and 28 page tests in a release gate) that pass in a fresh session.

After you log in again Bulbboard starts with the new login, and a new service, started by the next
`claude` command, adopts the old sessions but cannot give them the new login.

Bulbboard tells such a session from the process table (macOS only): its pty host lost its service
(parent pid 1) or runs under another one than the live one, or its process started before your
console login. Its line says **Started before you logged in again; restart it**, Health lists it under
*Background sessions run under this login*, and the orchestrator is also in Calls for you. **Restart**,
on the page only, stops the session (`claude stop`; when its service does not stop it, SIGTERM to its
own claude process and pty host, each checked first, see [security-model.md](security-model.md#what-a-request-can-ask-for))
and resumes the same conversation under this login. It asks first, under the session's line
or the orchestrator's: a turn in progress is cut off, the conversation is kept.

When the service itself started before your login, every session it starts has the old login too, so
Restart refuses and Health says what to run in a terminal: `claude daemon stop --any --keep-workers`
when your Claude Code lists `--any` (2.1.325 does; an older one answers "unknown option --any"), else
`kill <pid>` with the old service's pid. Either way the background sessions keep running; the next
session list starts a new service under this login, and Restart on each line then starts each session
again under it.

## Start at login

Turned on in Settings, Bulbboard app, **Start at login** writes the server's LaunchAgent
(`~/Library/LaunchAgents/com.bulbboard.server.plist`, the one `npm run setup` writes), and in the
Mac app also adds the app to Login Items. It takes effect at your next login: launchd starts the server
(and starts it again if it crashes), and the app opens on the menu bar. Turning it off removes both; the
server that runs now keeps running until you quit with Stop everything or log out. Nothing is started
or stopped at the moment you switch it. When the server starts at login already (`npm run setup` wrote
its LaunchAgent) and the app does not, the Mac app offers **Open the app at login too** under it.

In System Settings › General › Login Items & Extensions › Allow in the Background, the server's item is
**Bulbboard**, "item from an unidentified developer", with a generic icon, with or without the Mac app. The
LaunchAgent's first program is a three-line script named `Bulbboard` in the data folder
(`~/.config/bulbboard/Bulbboard`), which hands its arguments to `/bin/zsh`, and macOS names the item after
it. Apple: when it can't attribute a LaunchAgent to an app and the executable isn't signed, System Settings
shows the executable name from `ProgramArguments`
([Updating helper executables](https://developer.apple.com/documentation/servicemanagement/updating-helper-executables-from-earlier-versions-of-macos)).
The same page says why `AssociatedBundleIdentifiers`, which would add the app's icon, is not used: the
program's Team Identifier must match the app's, and neither `/bin/zsh` nor the app, signed ad-hoc on your
Mac, has one that could. A LaunchAgent an older version wrote gets the script the next time the server
starts, or with `bulbboard setup`; macOS may then say once that a background item was added.
