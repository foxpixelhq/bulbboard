# macOS and your repo folders

macOS asks every app separately before it may read Desktop, Documents and Downloads (System Settings,
Privacy & Security, Files and Folders), and iCloud Drive may sync Desktop and Documents. Both get in the
way of sessions:

- **A Claude Code update can lose the permission.** The switch for `claude` stays on, but macOS stops
  applying it to the new binary, so new sessions in those folders end at once with `EPERM` ("Operation
  not permitted"), and running ones fail on `ls`, `cat` or `git status`. Turning the switch off and on
  again fixes it.
- **iCloud can move files to the cloud** (Optimize Mac Storage). Reading one downloads it, so git and
  npm wait minutes. Bulbboard checks with `find -flags +dataless` (metadata only) whether the files git
  or npm would read are evicted; if so it does not run them there and lists the repo under "only in
  iCloud".

So keep repos in a folder of their own, such as `~/Developer` or `~/code`: no permission to lose and no
files moved away. The setup guide and `npm run setup` propose `~/Developer` when it exists and warn
when a repo folder lies in one of the folders above; so does `bulbboard checkup` (Health, Sources).
Bulbboard never moves a repo itself; if you move one, do it while no session runs in it, then change
Repo folders in Settings.

When macOS blocks a folder anyway, **Needs you** at the top of the Inbox says so in one entry: which sessions it
stopped, the steps, a button that opens System Settings at Files and Folders, and **Try again**. Bulbboard notices it from:

- a background session whose start failed with EPERM (`~/.claude/jobs/<id>/state.json`: state `failed`,
  a detail naming EPERM);
- a session whose tool results in its current turn say "Operation not permitted" while it works in a
  protected or iCloud folder and has stopped to ask you;
- the check after a Claude Code update: when `claude --version` changes, Bulbboard starts one
  session without a task (no model call) in the first repo inside a protected folder, waits until it is
  up or has failed, and removes it again (`bulbboard-access-check`; the result is kept in
  `~/.config/bulbboard/claude-access.json`).

To fix it: System Settings, Privacy & Security, Files and Folders, find `claude`, switch the folder off
and on again. If `claude` is not listed, or it still fails, move the repo outside Documents, Desktop,
Downloads and iCloud Drive, for example to `~/Developer`, where macOS asks no permission. Then press
Try again: background sessions whose take-over or wake was refused are woken, ones that stopped on the
error are asked to retry the failed step, and the check after the update runs again. A start that was
refused never ran, so it has no conversation to wake: Try again says to start it again with its task.

Bulbboard never opens or suggests Full Disk Access. It is granted to a whole program, not a folder:
it lets that program read every file on the Mac, and given to `node` it covers every Node script you
run. Files and Folders covers the one folder; a folder macOS does not guard needs no permission at all.

Take over is safe here too: it starts the background session first, waits until it is up, and only
then ends the session in your terminal. If the start fails, your terminal session keeps running and
the page says why.

Bulbboard's own folder can be evicted too (a clone in `~/Documents` with Optimize Mac Storage on).
Started as a login item, Bulbboard cannot download those files, so it checks its folder the same way:
at startup it writes what it found to the server log, `bulbboard checkup` and Health list it under
"Bulbboard's own files", and the page, instead of a bare `{"error":"Not found"}`, says which files
iCloud moved and what to do: turn off Optimize Mac Storage (System Settings › Apple Account › iCloud ›
iCloud Drive), or select the folder in Finder and choose Download Now (Keep Downloaded keeps it there).
When macOS refused to read a file and nothing is in iCloud, the page names the privacy setting instead.
