# The task board: moves between columns

Tasks (`#/tasks`) has three columns: **To do** (with the **Proposed** group at its top), **In progress** and
**Done**. A tile is moved by dragging it (mouse, touch, or the keyboard on its grip) or with **Move to** in its
details. A move is never "set the state": each one calls an action the CLI has (`bulbboard tasks move`,
`accept`, `start`, `done`, `drop`), so the page gets exactly what the CLI gets, and is refused in the CLI's
words where the CLI would be refused. The table below is the one rule; `public/task-moves.js` holds the same
table as one map, `test/tasks-server.test.ts` checks every row against the real server, and the real-server tests of
`test/e2e/tasks.spec.ts` carry them out on the page by mouse, keyboard and Move to.

Only the page, that is the person, drags. A worker session never moves a task: the actions refuse it
(`tasks move`, `accept`, `done` and `drop` are the plan's, see [security-model.md](security-model.md)).

## Every column pair

`<id>` is the task's id. A refusal is shown on the target column while a tile is held over it, and said once (see
[What is said, and where](#what-is-said-and-where)); nothing is sent to the server.

| From | To | Allowed | Action | Asks first | Refusal (the CLI's words) |
| --- | --- | --- | --- | --- | --- |
| To do | To do | yes | `tasks.move` (before or after the task it lands next to) | no | |
| To do | Proposed | no | | | Only tasks in To do can be moved, and only among each other. |
| To do | In progress | no | | | `<id>` is a proposal; accept it first: tasks accept `<id>`. (a proposal) · `<id>` has a spec that is not accepted yet. Only the person accepts it: Accept on the page, or their reply in the chat (tasks spec-accept `<id>` --quote "&lt;their reply&gt;"). Nothing starts before. (a spec not accepted) · Name the worker session: tasks start `<id>` --worker &lt;name&gt;. (otherwise: Start in the task's details picks the session) |
| To do | Done | yes | `tasks.done` | the release it shipped in (optional), then Mark done | |
| Proposed | To do | yes | `tasks.accept` (after the task it lands under, or first) | no | |
| Proposed | Proposed | no | | | Only tasks in To do can be moved, and only among each other. |
| Proposed | In progress | no | | | `<id>` is a proposal; accept it first: tasks accept `<id>`. |
| Proposed | Done | no | | | `<id>` is a proposal: accept it (tasks accept `<id>`) or drop it. |
| In progress | To do | no | | | Only tasks in To do can be moved, and only among each other. |
| In progress | Proposed | no | | | Only tasks in To do can be moved, and only among each other. |
| In progress | In progress | no | | | Only tasks in To do can be moved, and only among each other. |
| In progress | Done | yes | `tasks.done` | the release it shipped in (optional), then Mark done | |
| Done | any | no | | | `<id>` is already done. (or dropped) |

Done stays allowed for a task in To do whose spec is not accepted: Done is the person's own call on the work, which
the spec's accept only gates the start of.

Two actions are not a column move and live only in the task's details:

- **Drop** (`tasks.drop`), for any task not finished, a proposal included: asks first, then the task is in Done as
  dropped.
- **Start** (`tasks.start`), for a task in To do whose spec is accepted (or that has none): asks which live
  session works on it, then the task is in progress with it.

Reopening a finished task (Done back to To do) does not exist: the store has no such transition, and a done task
may already be released.

## The tile

A tile holds two controls and no other: its title, the button that opens the task's details (named by the id and
the title), and its grip, a real button named "Move" and the title. The grip is the handle a drag needs apart from
the title: a focusable one for the keyboard, and a visible one for a finger. A finished task has no grip. Every other
action is in the details.

## On a phone

At 900 px and narrower the columns stand one under the other, and the details open as a sheet from the bottom of
the screen, as wide as it, at the same width. A drag there only reorders the list it started in (with the page
scrolling when the tile nears an edge); **Move to** in the task's details moves it between columns.

## The keyboard

The grip on a tile picks it up with Space or Enter. Up and Down move it within its list, Left and Right to the column
before or after, Space or Enter drops it, Escape (or leaving the grip) puts it back.

## What is said, and where

Every pick-up, position, drop, cancel and refusal is said once, in one live status line. While the task's details are
open, the page under them is inert (a modal), so what happens in them, a refusal from Move to among it, is said only in
their own status line; `#task-status`, the status line of Tasks, says it only when no dialog is open. The same event
is never said in both.

# The Roadmap: moves between columns

The Roadmap (`#/roadmap`) is the same board for ideas: three columns in a row, **Ideas**, **Later** and **Next up**,
and under them, as a row of its own, the **Plan**, where an idea goes to become a task. It uses the same tile, the same details (the one dialog), the same drag
by mouse, touch and keyboard, and the same Show all as Tasks, with the same tile rules, phone layout, keyboard and
status line as above. An idea is moved by dragging it or with **Move to** in its details; each move calls an action the
CLI has (`bulbboard ideas move`, `ideas plan`), so the page gets what the CLI gets, and is refused in the CLI's words.
The table below is the one rule; `public/idea-moves.js` holds the same table as one map, `test/ideas-server.test.ts` checks
every row against the real server, and the real-server tests of `test/e2e/roadmap.spec.ts` carry them out on the page.

The Plan is where an idea lands to become a task: the task is last in To do on Tasks, keeps the idea's id (its tile says
"From idea i5" in its details), and the idea leaves the three columns. The Plan column keeps it as a tile that says
which task it became, the newest five first, the rest behind **Show all**. Only the page and the orchestrator move
ideas: a worker's move is refused (see [security-model.md](security-model.md)).

| From | To | Allowed | Action | Asks first | Refusal (the CLI's words) |
| --- | --- | --- | --- | --- | --- |
| Ideas, Later or Next up | the same column | yes | `ideas.move` (before or after the idea it lands next to) | no | |
| Ideas, Later or Next up | another of the three | yes | `ideas.move` (before or after the idea it lands next to; last in an empty column) | no | |
| Ideas, Later or Next up | Plan | yes | `ideas.plan` | no | |
| Plan | any, the Plan included | no | | | `<id>` is already on the plan as `<task id>`. |

An idea on the Plan has no grip and no **Move to**: nothing moves it back (an idea is not made a task twice, and the task
may be started already). **Move to** in the details offers every zone but the one the idea is in. The plan being full
(the most tasks there may be) refuses **Plan** in the server's words, said where the move was made, and the idea stays.

# The repo filter of both boards

Tasks and the Roadmap each have one repo filter (`fillRepoFilter` in `public/board.js`), above the board: **All**, a chip
per repo that has a tile on that board, and **No repo** where some tile is in no repo. With no tile at all the filter is
not there, and the board is its [empty view](design-system.md#empty-view). The chip shown is pressed, and the filter says it is on in words ("Only storefront"), so a board
that shows part of what there is never looks complete. The counts under the heading and **Show all** count the tiles shown. The choice is
kept per board in this browser (`bulbboard-task-repo`, `bulbboard-idea-repo`) and holds over a reload; when the repo
chosen has no tile left, the board shows everything again.
