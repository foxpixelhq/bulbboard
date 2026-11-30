# Glossary: the telephone words

Bulbboard shows your Claude Code sessions as lamps on a board, and a few of its words come from the old
telephone exchange. Each one below has its plain meaning first, because the telephone word is never the only
thing that says what is going on: the page keeps the plain words beside it (in the legend, in a `title`, in
what a screen reader reads out). Everything else on the page keeps its plain name: Settings, Health,
Tasks, Inbox and the rest are not renamed.

How to read the tables: **Plain meaning** is what it is on the page. **Telephone origin** is where the
word comes from. **Where** is where you meet it. The origins are from the history of manual telephone
exchanges, in the way the books and manuals describe them: an operator at a board of jacks and lamps,
joining two lines with a pair of cords.

## Who is who

On the old board an *operator* sat at the panel, watched the lamps, answered the one that lit and joined the
caller to the line they asked for ("Number, please?"). Bulbboard uses that picture in prose only:

| In the picture | In Bulbboard | Note |
| --- | --- | --- |
| The operator | You | Docs voice only. The page says "you", and never shows "Operator" as a label: in Claude's own vocabulary an operator is the business that deploys a model, and in Bulbboard's code `operator` already means you. |
| A line (a lamp and its jack) | A session | The page says "session" or "worker"; "line" is used in decoration and in this prose. |
| The supervisor, who watches the floor, hands out work and relieves operators at a shift change | The orchestrator | May be called *Supervisor* in prose; the page keeps "Orchestrator". |
| The exchange | Bulbboard itself, and its status screen | The status screen draws calls running between capitals through one exchange. |

## What the page says

| Telephone word | Plain meaning | Telephone origin | Where |
| --- | --- | --- | --- |
| **Calls for you** | Everything that waits for your answer: a session with a question, a permission prompt or a dialog, and what blocks work (the plan pause, a folder to trust, a Claude Code update). Findings, guardrails and finished reviews are for the agents and are not calls. | "There is a call for you": the operator announcing a call to the person it was for. | The Now strip, the Inbox, ⌘K (the first group), the browser tab's count "(2) calls". |
| **No calls for you** | Nothing waits for your answer. A screen reader reads "Nothing needs you right now". | A board with no lamp lit. | The Now strip when it is empty. |
| **Calling** | The session waits for you (its lamp is rose, with a ring, and pulses; the only look that moves). Always shown with "waiting for you" beside it, or read out with it. | On a manual exchange a subscriber lifting the handset lit the line's lamp: that line was calling the operator. | The lamp legend, the count in the Now strip, a session's status. |
| **Exchange lamp** | The version chip in the toolbar: Bulbboard's own lamp, always with its words (the version, or Updating…, Reconnecting…, Security, Page error) and a count of what it holds. Quiet, unlit, with *up to date*, or with *update* or *to do* and a count when something waits for you but nothing must be done now (an update, newer files on disk, a setting waiting for a restart, an older Mac app); Calling, rose with a ring and pulsing, only for a security release (*Security*) or a page error; Working, steady: an update runs or the server is being reached again. It never lands in Calls for you: what it holds is not a session waiting for an answer. It opens a panel with the buttons. | The lamp of the exchange itself on the board, not of a subscriber's line: it says how the exchange is, not who is waiting. | The toolbar (the rail's foot on a wide page), the panel it opens, Settings › Updates. |
| **Answer** | Open the session's terminal to answer it. | The operator answers the lit line. | The Answer button in the Now strip and the Inbox. |
| **On hold** | The session waits on someone or something else, not on you (its lamp is Quiet, unlit). Always shown with "waiting on others". | A connected party the operator set aside while she attended to something else. | Rows and chips say "waiting on others"; the board and the Now strip's quiet count say "on hold". |
| **Trunks** | How many background sessions may run at once (the setting `maxBackground`). A start above it waits in the queue until one stops. Not the git `trunk` branch. | A trunk is a line between two exchanges. It is limited, and when all are busy a call waits or tries another route. | Settings, shown as "Trunks (sessions at once)". |
| **Number, please?** | The placeholder of the ⌘K field. The field's label is still "Jump, ask or run". | The operator's opening line to a caller. | The ⌘K field and the palette. |
| **One moment, please…** | Bulbboard is starting, reading your sessions or reconnecting. The line under it says which, in plain words. | What the operator said while she put a call through. | The status screen. |
| **Hand off** | The orchestrator passes its work to a fresh one at a safe point: a shift change. | Operators relieved each other at the board and handed over what was pending. | The orchestrator's line and `bulbboard handoff`. |
| **Lamps, jacks, cords** | The lamp per repo and per session, the socket around it, and the lines of the status screen's map. | The parts of the board: a lamp next to each line's jack, cords joining two jacks. | Everywhere the lamps are. |

## What the command line says

Two verbs have a second name. The first name keeps working, with the same options and the same output,
and both are in `bulbboard --help`.

| Telephone word | Same as | Plain meaning | Telephone origin |
| --- | --- | --- | --- |
| `bulbboard listen <session>` | `bulbboard read <session>` | The text the session's screen shows now, without attaching to it. | An operator listening in on a connected line. |
| `bulbboard hold <what> [--for 90m]`, `bulbboard hold --clear` | `bulbboard waiting-on …` | Mark the session this runs in as waiting on someone else, and take the mark off again. | Parking a party on hold. |

The orchestrator's brief and the worker's brief keep the first names, so nothing a script or a session
already does changes. The exit code 3 of `wait` ("waiting on you") is unchanged.

## What stays plain

These are not renamed, because the metaphor would hide what they are: Settings, Health, Tasks (To do, In
progress, Done), Repos, Inbox, Decisions, Guardrails, Findings, Reviews, Council, Agents, Keep awake, Plan
usage, Folder trust, Setup, Tour, Terminals, Start, Send, Stop, Wake, Take over, Restart, Update, Idle,
Stopped, At the plan limit, Queued, No session, Orchestrator, Workers and Sessions. The words that appear
beside a plain one only in a legend or a count (Calling, On hold) never replace it in a row or a message:
a row says "waiting on others", and a notification says "Calling (waiting for you)", as the lamp legend does.

**Heavy run** and **Heavy-run slots** stay plain too, because sessions type them into commands: a heavy
run is a heavy command (a test suite, Playwright, a build) run through `bulbboard heavy-run`, and the
slots (the setting `heavyRunSlots`, "Heavy-run slots (heavy commands at once)" in Settings, Limits) are how
many of them the sessions of your user run at once; the others wait for a slot. `--exclusive` takes every
slot and runs alone. Unlike Trunks, which counts sessions, the slots count commands.

**Work pace** stays plain as well: the control at the top of Settings, Limits (Light, Balanced, Full speed,
Custom) that sets Trunks, Busy at CPU, Keep memory free, Heavy-run slots and Subagents per worker together.
The level is read from those five values and never stored; Custom means they match no level.

## Left out on purpose

"Operator" as the orchestrator's name, "Lines" as a name for sessions and "Exchange" as a name for repos each
collide with an existing meaning, so they stay in prose. "Conference call" for a council would be backwards:
the seats review blind, and a conference lets everyone hear everyone.
