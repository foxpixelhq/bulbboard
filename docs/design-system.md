# The design system

The page's one set of decisions: its tokens, its lamps, its components with every state, the rules each view
follows, its words and its layout at three widths. It is written from what the page already is
(`public/palette.css`, `public/styles.css`, [lamps.md](lamps.md), [features.md](features.md#the-lamps)) and from
the maintainer's decisions about the look, quoted below.

Every change to the page is held to it. The design-principal review seat reads this page first
(`reviewers/roles/design-principal.md`): a change that departs from it is a finding, and a change that brings a
new pattern adds it here in the same change. Where a value here and a file disagree, the file is what the page
draws; fix whichever is wrong in the same change. `test/palette-css.test.ts` and `test/lamp-states.test.ts`
fail when a token of the palette or a look of the lamp is not named on this page.

## Contents

- [Rules](#rules)
- [Tokens](#tokens): colour, type, spacing, radii, elevation, motion
- [Lamps](#lamps)
- [Components](#components): tile, group head, tabs, queue row, chosen rows, bulk result, buttons, switch, the Calls for you card, step rails, empty view
- [Words](#words)
- [Layout](#layout) at 320, 390 and 1440 px
- [Changing the system](#changing-the-system)
- [Where the page departs from this today](#where-the-page-departs-from-this-today)

## Rules

Each rule is a decision of the maintainer's, quoted as it was recorded, then what it means for every view.

### No walls of text

"The page shows people no walls of text and no file paths: each item says what it does in a short sentence,
with its button and Undo; paths, commands and change details are not shown in the UI (they stay in docs and
logs)."

An item is a name, one short sentence and at most one button. A path, a command, a config key or a diff is
never on the page; a link to the doc that has it is.

### Gold for what works

"Health: the tiles at the top stay (they are clear); MCP servers go into collapsible sections, Connected and Not
connected; things that work show a lit gold lamp, not an idle one; not-signed-in servers must not look more
alarming than they are."

Gold is the colour of what works or runs (the Working look). Rose is only for what the person must act on or
what has failed. Something off, unused or not signed in is Quiet: it is not a problem until the person wants it.

### Mockups first

"Before a worker implements a redesign of a view, [the maintainer] sees mockups of the new views (desktop and
phone) and accepts them."

A new view or a redesign starts as mockups at 1440 and 390 px (320 px too when the layout changes there), in
both themes, built on the real `palette.css` and `styles.css`, reviewed by the design-principal seat, then
accepted. Only then is it built.

### One convention in a view

"Health uses one convention in every section: items are tiles like the tiles at the top of Health, shown per
section (MCP Connected, MCP Not connected, Setup, Keep awake and the rest), not rows of a list."

A view picks one way to show its items and uses it in every section. Where the items are things with a state,
that way is the [tile](#tile), in a section with its label, not a list in one section and tiles in the next.

### Design work goes to the design agent

"When [the maintainer] asks for a design change, a design agent does it: a worker on opus/high working as the
design-principal role with the apple-design and frontend-design skills, and a design-principal review before
[the maintainer] sees the result; never an ordinary worker."

### Tiles line up

"Tiles always line up: every tile in a row (and in its grid) has the same size, and the text inside starts at
the same line in every tile; a tile with an extra sentence must not break its row."

In a grid of two or more columns every row is as tall as the grid's tallest tile, the lamp, the name and the
sentence of every tile start on the same lines, and the buttons stand on one line at the tile's foot. In one
column no tile stands beside another, so each tile takes its own height.

### The Fails look

"Health mockups version 3 [of the Health redesign] are accepted as shown, including the failing server's own
still rose lamp; stage 2 builds Health to them."

Failed has a lamp look of its own, a full and still rose disc: [Lamps](#lamps).

## Tokens

### Colour

Every colour is a token of `public/palette.css` and nowhere else; `styles.css` uses them with `var()`
(`test/palette-css.test.ts`). The page has a dark theme (the default), a light one on warm paper (the system's
light scheme or the Theme button), and the dock, which stays dark in both because Claude Code draws its screen
for a dark background. Use a semantic token; a raw palette colour only where the table says so. Ratios are
measured against `--night` and `--panel`.

#### Text

| Token | Dark | Light | Use | Contrast (night / panel) |
| --- | --- | --- | --- | --- |
| `--ink` | #fbefe4 | #2a1530 | Names, titles, body text | 16.2 / 15.1, light 15.4 / 14.1 |
| `--ink-soft` | #dcc6d4 | #4f3550 | A tile's sentence, a lede, an outlined button's label | 11.4 / 10.6, light 9.8 / 9.0 |
| `--ink-faint` | #ab8ea3 | #7a5c74 | Counts, section labels, what is off or calm | 6.2 / 5.8, light 5.3 / 4.9 |
| `--accent-ink` | gold | mauve #80426e | Links, the focus ring, hover of an outlined button | 13.1 / 12.1, light 6.6 / 6.0 |
| `--work-ink` | gold | #8a5a12 | The word beside a Working lamp ("working", "done") | 13.1 / 12.1, light 5.4 / 5.0 |
| `--busy-ink` | peach | #a2502a | Something under way: an update step running | 9.2 / 8.5, light 5.2 / 4.7 |
| `--others-ink` | peach | #9a4a26 | "Waiting on others", the Others chip | 9.2 / 8.5, light 5.7 / 5.2 |
| `--bad-ink` | rose | #b3263e | "needs you", "failed", an error | 8.4 / 7.8, light 5.9 / 5.4 |
| `--menu-danger-ink` | (`--bad-ink`) | #9e2038 | A menu's Remove…; the light theme alone darkens it | light 7.1 |

#### Surfaces and lines

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--night` | #1d0f23 | #fbf4ee | The page |
| `--panel` | #28142f | #f5e9e1 | Raised areas: a needs-you tile, a card, a step |
| `--line` | #47284f | #e4d0d8 | Rules between rows, a calm tile's border, a group head's border |
| `--hover` | plum at 25 % | plum at 7 % | The wash of a hovered row |
| `--rail-bg` | #231229 | #f7ece5 | The rail down the left, a shade under the page |
| `--board-hi`, `--board-lo` | #34193d, #211026 | #fffaf5, #f1e2d8 | The Now strip's gradient and the boards |
| `--need-waiting-bg` | #2f1530 | #fbe6e6 | The Calls for you card holding a call |
| `--alert-bg` | #3a1730 | #fbe6e6 | An alert line |
| `--danger-bg`, `--danger-line` | #2c1230, #8a3a52 | #fbe6e6, #d68a98 | A destructive confirmation, a danger button's border |
| `--terminal-bg` | #150b1a | (dark in both) | A terminal |
| `--menu-shadow` | black at 45 % | plum at 18 % | The only shadow: menus and sheets that float |

#### Marks

| Token | Dark | Light | Use |
| --- | --- | --- | --- |
| `--gold-mark` | gold | #8a5a12 | Selection: the current view, the current step, a chosen card (gold is 1.2:1 on paper, so paper darkens it to 3:1 or more) |
| `--handle-focus` | #a46f98 | (dark in both) | The dock handle's focus line on the terminal (4.8:1) |
| `--others` | #e0a95a | #c98a2e | Waiting on someone else: amber, between gold and peach |

#### The palette itself

Four colours and a rose; use them directly only for fills and edges that are no text.

| Token | Value | Use |
| --- | --- | --- |
| `--plum` | #522d60 | The source of the surfaces |
| `--mauve` | #80426e | An outlined button's border; the light theme's accent |
| `--peach` | #f2a67b | A needs-you tile's edge, the view count, something under way |
| `--gold` | #ffd38b | What works or runs: the Working lamp, the filled primary button, a meter |
| `--rose` | #ff8f8f, light #e0566b | Outside the palette on purpose: only what the person must act on and what failed |

#### Lamps, the board and the status screen

The lamps' looks and sizes are [Lamps](#lamps). Their tokens:
`--lamp-busy-face`, `--lamp-busy-edge` (Working);
`--lamp-call-face`, `--lamp-call-face-hi`, `--lamp-call-face-lo`, `--lamp-call-edge`, `--lamp-call-pulse`,
`--lamp-call-ring` (Calling, the ring #ff8f8f, light #b3263e);
`--lamp-off-hi`, `--lamp-off-lo`, `--lamp-off-ring`, `--lamp-dent` (Quiet, the ring #a46f98, light mauve);
`--lamp-rim` (clear on the dark page, mauve on paper);
`--lamp-ring`, `--lamp-size-normal`, `--lamp-size-medium`, `--lamp-size-small`, `--lamp-size-tiny`,
`--lamp-outer-normal`, `--lamp-outer-medium`, `--lamp-outer-small`, `--lamp-outer-tiny` (the geometry).
The board the lamps sit in: `--socket`, `--socket-shadow`, `--board-socket-hi`, `--board-socket-lo`. The light
running along the status screen's lines: `--spark-hi`.

#### Data

Charts, chips and modules keep colours of their own, apart from the board's, so a chart never reads as a state.

| Token | Use |
| --- | --- |
| `--model-opus`, `--model-sonnet`, `--model-haiku`, `--model-fable`, `--model-other` | One colour per model family in the token chart (checked with the dataviz validator) |
| `--chart-weekend`, `--chart-today` | Washes behind the chart's weekend and today columns |
| `--origin-yours`, `--origin-web`, `--origin-bulbboard`, `--origin-review`, `--origin-claude`, `--origin-unknown` | Where an agent or skill comes from: its chip and dot (4.5:1 or more on paper) |
| `--module`, `--module-bg` | What a module added: its chip, its icons |

### Type

One family, Archivo, variable in weight (300 to 800) and width (62 to 125 %), shipped with the page
(`--sans`); `--mono` only for code. Sizes are px: the page is not zoomed (lamps.md, Where a lamp stands).
Hierarchy is size, weight and width together; a heading is wider (`font-stretch` 112 %), not only bigger.
Counts use `font-variant-numeric: tabular-nums`.

| Step | Size / weight / width | Line | Where |
| --- | --- | --- | --- |
| View title | 22 / 750 / 115 % | 1.5 | `.view-head h2`: Health, Tasks |
| Step title | 20 / 650 / 112 % | 1.5 | A step of the setup guide |
| Body, name | 15 / 400, a name 600 (550 on a calm tile) | 1.5 | The page's text; a tile's name; a group head (650) |
| Call title | 15 / 600 | 1.3 | The Calls for you card, two lines at most |
| Lede | 14 / 400 | 1.5 | A section's one sentence, a step rail's label (600) |
| Sentence | 13.5 / 400 | 1.5 | A needs-you tile's sentence; the filled button (600) |
| Small | 13 / 400 | 1.5 | A calm tile's sentence, meta lines, the group summary |
| Control | 12.5 / 400 | 1.5 | An outlined button, `small`, code |
| Section label | 12 / 700, tracking 0.08em, upper case | 1.5 | `.panel > h3`, the label of a section: the only upper case |
| Kicker | 11 / 700, tracking 0.08em, upper case | 1.5 | "Calls for you" on its card, the view count |

New work uses these steps. 10, 11.5, 16, 17, 18 and 19 px are on the page too and are not steps: do not add more.
Tracking stays near 0 below the section label; a mark word is 0.85em of its name.

### Spacing

No spacing tokens yet: the scale is a set of values, and new work uses only these.

| Value | Use |
| --- | --- |
| 2 | Between a name and its sentence; the step rail's rows |
| 4 | The view head's gap; a button below its sentence |
| 6 | Between buttons in a row (vertical); between a group head and its summary |
| 8 | Between calm tiles; between buttons (horizontal); between groups' parts |
| 10 | Between needs-you tiles; between a group and the next |
| 12 | A tile's lamp to its text; a tile's vertical padding |
| 14 | A tile's horizontal padding; a section label's top |
| 18 | Between cards in a column |
| 22, 24 | A step card's padding |
| 28 | Between sections of a view |
| 32 | Between a rail of steps and its body |
| 64 | The foot of a view |
| `--gutter` | The page's edge: `clamp(16px, 2.4vw, 32px)` |

More space above a section than inside it; a group's parts closer to each other than to the next group.

### Radii

A radius grows with its surface, and a box inside another has a smaller one.

| Radius | Where |
| --- | --- |
| 3 | A meter, a small focus ring |
| 5 | An outlined button |
| 6 | A filled button, a jack, the focus ring's default (`--focus-radius`) |
| 7 | A tile, a group head, a step of the rail |
| 10 | A card: a step of the guide, a panel |
| 12 | The Calls for you card; the switch's track (half its height) |
| 50 % | Lamps, a switch's knob |
| 999px | Pills and counts |

### Elevation

The page is flat. A surface stands forward by its fill (`--panel` on `--night`) and its border, never by a
shadow. `--menu-shadow` is the one shadow, for what floats over the page (a menu, a sheet). The lamps' glow is
part of the lamp, not elevation.

### Motion

Motion answers what the person did or says that something is calling; nothing else moves.

| Motion | Duration and curve | Where |
| --- | --- | --- |
| A press, a hover | 120 ms ease or ease-out | A switch's knob, a fade on hover |
| A turn | 150 to 200 ms ease-out | A disclosure's chevron, a group head's chevron |
| A move that follows the person | 180 ms ease | The tour's ring going to the next part |
| A screen leaving | 220 ms ease-out | The status screen fading when the page is ready |
| A card that turns over | 450 ms, `cubic-bezier(0.2, 0.7, 0.2, 1)` | An agent card of the setup guide |
| A highlight that fades | 1.2 s ease-out | The repo a jump landed on |
| The call | `--lamp-call-pulse`: 1.6 s ease-in-out, opacity to 0.4 and back | The Calling lamp alone |

- **Only the call moves on its own** in a view (the status screen, shown while Bulbboard starts, runs its own
  lights). A view does not fade or slide in; tiles do not animate on hover.
- **Reduced motion** (`prefers-reduced-motion: reduce`): the call stops pulsing and every transition is
  none (each rule that moves has its own block). The state is still clear: each look has its own shape.
- **Calm** (`:root[data-calm]`, the page hidden or in the background a while): every lamp stops, every
  animation pauses where it is.
- Feedback is at once on press, never only at the end of an animation. A lamp never stands under a transform
  (lamps.md): animate what holds a lamp by opacity, or move it without a fraction of a pixel.

## Lamps

Every lamp is the one component, `.lamp` in `public/styles.css`, drawn by `lamp()` in `public/dom.js`, with a
word beside it (the lamp is `aria-hidden`; the word says the state). A lamp has a look and a size and nothing
else of its own. The looks are the `LampLook` union of `dom.js` and the `.lamp[data-state]` rules of the lamp
block; the geometry is [lamps.md](lamps.md).

| Look | `data-state` | Face | Band | Moves | Means | Words beside it |
| --- | --- | --- | --- | --- | --- | --- |
| Working | `busy` | Gold, lit all over (`--lamp-busy-face`) | Its gold edge (`--lamp-busy-edge`), then the rim | Never; a glow at normal size | It works or runs ([gold for what works](#gold-for-what-works)) | working, done, connected |
| Calling | `waiting` | White-hot rose (`--lamp-call-face`), 1 px in from the band | A rose ring apart from the face (`--lamp-call-ring`) | Pulses (`--lamp-call-pulse`) | The person must act | calling, needs you |
| Quiet | `quiet` | Unlit, a dent (`--lamp-off-hi` to `--lamp-off-lo`, `--lamp-dent`) | A mauve ring (`--lamp-off-ring`) | Never | Everything else: idle, off, not signed in, on hold | idle, on hold, stopped, not signed in, allowed |
| Fails | `failed` | A full disc, rose deepening to `--lamp-call-face-lo` (`--bad-ink` at its heart, so paper darkens it), crossed by a bar: 2 px tall across the face's whole width, through its middle, in `--night` | The call's edge (`--lamp-call-edge`), no gap | Never: something is broken, not calling | It failed and stays failed until fixed | failed |

- **Fails is accepted ([the Fails look](#the-fails-look)) and built with the Health redesign**: its rule is in
  the lamp block, `failed` in `LampLook`, and `bad` in `SESSION_WORDS` is drawn in it. It is
  still because a failure does not call for an answer now; it is rose and full because it must never read as
  fine. Its bar is the sign for no entry: a second background layer over the face (`linear-gradient`, clear to
  `calc(50% - 1px)`, `--night` to `calc(50% + 1px)`, clear after), whole pixels at every size.
- Every look has a shape of its own, so it reads the same without colour and without motion: Working a lit disc,
  Calling a ring apart from its face, Quiet an unlit dent in a ring, Fails a disc cut by a bar. Each stands 3:1
  or more against what is behind it in both themes, and Fails' bar 3:1 or more against its face
  (`test/lamp-contrast.test.ts` holds the arithmetic; the page is measured at every size in both themes by
  `test/e2e/motion.spec.ts`, Fails on `--night` and on `--panel` by `assertFailsLook`).
- **Sizes**: normal (18 px face, 22 outside), medium (14, 18), small (12, 16), tiny (8, 12), a 2 px ring at
  every size. A lamp in a line of text, a tile or a step is small; the nav dot is tiny. Small and tiny have no
  glow.
- A lamp never stands alone: the word is on the page, never only in a tooltip.

## Components

The tile's two weights, its even rows and the group head are the accepted Health mockups, in `styles.css` since the
Health redesign and drawn by `tile()` in `public/dom.js`. Every component here is on the page now.

Every component below is judged in each data state (empty, one, typical, overloaded) and each interaction
state (rest, hover, focus, pressed, disabled), at 320 and 1440 px, in both themes. **Pressed** is the hover
look applied on pointer-down with no transition, so a touch screen, which has no hover, still answers at once.

Focus everywhere is one ring: 2 px solid `--accent-ink` (`--peach` on a switch today, a gap), 2 px off the element, following its radius. It shows for the keyboard only (`:focus-visible`).

### Tile

One item with a state: its lamp, its name with the mark word, one sentence, at most one button. `.tile` in a
`.tiles` grid; one component in two weights ([one convention in a view](#one-convention-in-a-view)), so a whole view reads as one convention.

| Part | Needs you | Calm |
| --- | --- | --- |
| Use | The top of a view, and an item in a section that needs the person (one that fails) | Every other item of a section: a reference, not an alarm |
| Fill | `--panel` | None |
| Border | 1 px `--line`, a 3 px left edge in its tone | The same |
| Name | 15 / 600, `--ink` | 15 / 550, `--ink` |
| Sentence | 13.5, `--ink-soft` | 13, `--ink-faint` |
| Grid gap | 10 | 8 |

The left edge follows the lamp: peach for needs you, rose for fails (`data-tone="bad"`), gold for works
(`--gold-mark` on paper, where gold is 1.2:1), `--line` for off.
Box: padding 12 × 14, radius 7, the lamp small in a 10 px column, 12 px from the text, its top 6 px down so it
sits on the name's line. The name's mark word is in the tone's ink, 0.85em, and never breaks (`nowrap`).

| State | What it does |
| --- | --- |
| Empty | No grid (`.tiles:empty` is hidden). The section says in one sentence that there is nothing, or the section is left out; never an empty frame |
| One | One tile, one column wide, at the start of its row; it does not stretch to the full width |
| Typical | `repeat(auto-fill, minmax(min(100%, 300px), 1fr))`: three columns at 1440, one on a phone |
| Overloaded | Over about 12 items, a section's tiles go into [collapsible groups](#collapsible-group-head) by state. A long name breaks only after a colon (`plugin:` `github:` `github`), each part kept whole; a word with no break wraps at the tile's edge (`overflow-wrap: anywhere`) and never runs out of it. A sentence that will not fit one line wraps, and its row grows with it |
| Even rows ([tiles line up](#tiles-line-up)) | `.tiles.even`. In two or more columns: `grid-auto-rows: 1fr`, the button at the tile's foot (`.tile-foot`, `margin-top: auto`), so lamps, names, sentences and buttons share lines across the row. In one column (a container query on the section, whose content box has no gutter: under 610 px, where two 300 px columns and their gap no longer fit): `grid-auto-rows: auto`. `test/visual/check.ts`, `tilesOutOfLine`, measures it |
| Hover, pressed | The tile itself is not a control and does not react; its button does |
| Focus | On its button |
| Disabled | A tile is never disabled; its button may be, with the sentence saying why |

### Collapsible group head

Groups the tiles of a section by state ("Not connected 14", "Connected 22"). A heading holding a button
(`h4 > button.group-button[aria-expanded]`), the summary under it outside the button, then the tiles.

- Box: full width, min-height 48, padding 8 × 12, 1 px `--line` border, radius 7, no fill; the title 15 / 650
  `--ink`, its count 500 `--ink-faint` tabular; a chevron at the end, 2 px strokes in `--ink-soft`.
- The box is the same open or closed: nothing moves on toggle but the chevron, which turns in 200 ms (none
  with reduced motion).
- The summary (13, `--ink-soft`, a small lamp in the group's worst look) says in one sentence what is in the
  group and what to do, so a closed group still tells the person what they need.
- Open by default when the group holds something that needs the person; closed when it is all calm.
- An archive group (Agent notes: rows, not tiles) says the same in its summary, a quiet lamp and one sentence, and over twelve
  rows shows its newest eight and **Show all N** (the board's `showAllButton`); the row that is open or chosen is never hidden.

| State | What it does |
| --- | --- |
| Empty | The group is left out; a section with no group says so in its lede |
| One | The group holds one tile; still a group if its sibling has many, else no group |
| Overloaded | The count says how many; the tiles follow the tile's rules |
| Hover | Fill `--panel` at 60 % |
| Pressed | The hover fill, at once |
| Focus | The page's ring |
| Disabled | Never: a group that cannot open is not a group |

### Tabs

A tablist in a `--panel` box (`.matrix-tabs`: Agents, and Agent notes with a count), radius 9 (off the radius scale, see
the known gaps), each tab 13.5 / 600 at 105 %, `--ink-soft`; the current one `--ink` on `--night` with a 2 px `--gold-mark`
underline (gold itself is 1.2:1 on paper). After the name a count: 500 `--ink-faint` tabular, and `--bad-ink` 700 for the tab
that holds what waits for the person, shown only while something does (no 0: a count of zeros leaves with the empty view).

| State | Look |
| --- | --- |
| Hover | `--ink` |
| Pressed | The hover look |
| Focus | The page's ring (2 px `--accent-ink`, offset 2) |
| Keys | Arrow keys, Home and End move between tabs; only the current tab is in the tab order |
| Phone | 40 px tall; the bar scrolls on its own, the current tab is scrolled into view, and each edge fades 28 px only while there is more beyond it. The page never scrolls sideways |

### Queue row

A row of a list with a note panel beside it (`.queue-item`: the Inbox and Agent notes): a lamp, a title 14 / 600 and one
line in 13 `--ink-faint`. A Calling row says its mark word after the title ("needs you"), kept whole: a lamp never stands
alone. Hover `--hover`; the current row `--panel` with a 3 px `--gold-mark` bar inside its left edge; focus the page's ring.
Phone: 44 px tall, the title on two lines before it is cut, the lamp on its first line.

### Chosen rows

Rows a bulk action acts on: a 32 px column (44 on a phone) before the row with the page's checkbox: 16 px, radius 3, a
1.5 px `--ink-faint` edge on `--night` (a control's boundary needs 3:1), filled `--gold-mark` when chosen or mixed with its
mark in `--night`; hover and pressed `--accent-ink` edge, focus the ring. **Select all** stands in the same column over the
rows, in three states: none, some (mixed; a click on mixed chooses all) and all. Beside it "2 of 3 chosen" and, at the end,
the group's one action, which says the number it acts on (**Approve 2**, **Mark 92 as read**): disabled as "Approve chosen"
while none is chosen. A chosen row shows its whole title at every width. While rows are chosen, the panel's own button for the
same action is outlined, so one filled button is in sight.

### Bulk result

What a bulk action did takes the action's place in the group's summary: what was done, in the action's verb, and **Undo**,
which puts every item back (the server hands the inverse back with the answer, so Undo works after a reload too). It stays until
the next action in the view or the tab is left. The page's toast is not used for it: it is fixed under the toolbar and would lie
over the Calls for you card for as long as Undo is offered. A failed action says what failed in the summary, in `--bad-ink`,
and leaves the items as they were.

### Buttons

Two kinds. A label is a verb and says what happens ("Set up findings", "Trust the reviews folder"); "…" when
it opens a choice ("Change keep awake…"). One line: a label does not wrap (`white-space: nowrap`).

**Filled primary** (`.action-button`): the one action that moves the person on, at most one in a region.

| State | Look |
| --- | --- |
| Rest | `--gold` fill and border, plum text (12.0:1), 13.5 / 600, padding 6 × 14, radius 6 |
| Hover | A lighter gold fill (13.3:1) |
| Pressed | The hover fill, at once |
| Focus | The page's ring |
| Disabled | No fill, `--mauve` border, `--ink-faint` text |

**Outlined** (`.quiet-button`): every other action, a tile's one button included.

| State | Look |
| --- | --- |
| Rest | No fill, 1 px `--mauve` border, `--ink-soft` 12.5, padding 3 × 10, radius 5 |
| Hover | Border and text `--accent-ink` |
| Pressed | The hover look, at once |
| Focus | The page's ring |
| Disabled | `--line` border, `--ink-faint` text, no pointer |
| Danger (`data-kind="danger"`) | `--danger-line` border; hover `--rose` border and `--bad-ink` text |

A row of buttons wraps as a whole (`.button-row`, gap 6 × 8). On a phone a button's hit area is 44 px tall
or more.

### Switch

On or off, at once and undoable (`button.switch[role=switch][aria-checked]`), with its name and one sentence of
what it gives beside it (a Bulbboard power in the setup guide).

| State | Look |
| --- | --- |
| Off | 42 × 24 track, radius 12, `--night` fill, 1 px `--line` border; an 18 px knob in `--ink-soft` at the left |
| On | Lit as Working is: the knob moves 18 px right in 120 ms (at once with reduced motion), lit in the colour of what works ([gold for what works](#gold-for-what-works)) |
| Hover | Border `--accent-ink` |
| Pressed | The hover look, at once |
| Focus | 2 px ring 2 px off |
| Disabled | 55 % opacity, no pointer; the sentence says why |

The name says what it turns on, never "Enable"; the screen reader hears on or off from `aria-checked`.

### The Calls for you card

The Now strip's card (`.now-call`): the oldest call in full, or "No calls for you" in the same box, so the strip
never changes height. A grid of the lamp, the text and the action (Answer); 108 px tall (136 with a module's
line), padding 10 × 14, radius 12, 1 px `--line`, `--panel`.

| State | What it shows |
| --- | --- |
| Empty, calm | A Quiet lamp and "No calls for you" in `--ink-soft`; no button |
| One call | `data-state="call"`: a rose border (`--rose` at 45 %), `--need-waiting-bg` fill, a Calling lamp; the kicker "Calls for you" (11 / 700, upper case, `--bad-ink`) and how long it waited; the session's name and what it asks (15 / 600, two lines at most); one meta line (13, cut at its end, the whole text in its title); Answer |
| Typical, overloaded | The oldest call only; "+N more" at the kicker's end, and the Inbox has the rest. Nothing grows: "Calls for you" stays whole, how long it waited gives way first |
| A problem | `data-state="problem"`: Claude Code cannot start, said in the call's place, a peach border, up to three lines |
| A failed Answer | The card grows to hold what failed, four lines at most in `--bad-ink` |
| Hover, pressed, focus | On Answer and "+N more"; the card itself is not a control |

### Step rails

A list of steps beside the step that is open, as in the setup guide (`.guide-steps`, a 300 px rail beside a
720 px body, 32 apart).

| State | Look |
| --- | --- |
| A step | A button: a small lamp, the step's name (14 / 600, `--ink-soft`), its mark word kept whole; padding 9 × 12, radius 7, no border |
| Current | `aria-current="step"`: `--panel` fill, `--line` border, `--ink` text, a 3 px `--gold-mark` bar inside its left edge |
| Hover | The `--hover` wash |
| Pressed | The hover wash, at once |
| Focus | The page's ring |
| Done, needs you | The lamp and the word say it: Working for done, Calling for needs you |
| Overloaded | Up to about eight steps; more is a sign the flow needs splitting |
| Phone (760 px and below) | One column: the rail above the body, still a list (padding 7 × 12), every step on screen |

The compact form, for progress inside a line (`.update-steps`): steps in a row that wraps, 13 px, `○` to come
(`--ink-faint`), `●` now (`--busy-ink`, 600), `✓` done (`--accent-ink` mark, `--ink-soft` text).

### Empty view

A view, or the part of one that holds its items, with nothing in it yet (`.empty-view`, `emptyView()` in
`public/empty.js`): a drawing and one line, centred in the view (see Alignment), with no
fill and no border (never an empty frame). It
replaces texts such as "Nothing planned." Accepted with its mockups: "1 ok 2 tak 3 tak".

- **Drawing** (`.empty-art`, `aria-hidden`): a small piece of the exchange map at rest, the quiet exchange. One
  lit lamp, Working, normal size: Bulbboard itself, running ([gold for what works](#gold-for-what-works)); Team
  adds Quiet lamps, the team's exchanges. No Calling lamp: nothing in an empty view needs you. Lines in one tone
  (`--ink-faint`, 1.5 px, at 0.75), level, upright or at 45°, bends rounded as the map's (`BEND`); **solid is what
  is there, dotted (2 px dots, 6 apart) is where things will come**; stations are open rings (4 and 5.5) on
  `--night`. No text in the picture and no motion. Every colour is a token, so both themes follow.
- **Size**: 264 px wide, the same at every width (it fits 320 px); as tall as its ink plus 14 px of air above and
  below, measured from the drawing (`AIR`). Its lamps are the [lamp](#lamps) component laid over the drawing at
  whole pixels; the ink starts 19 px into the canvas (`margin-left: -19px`), so it lines up with the line's text
  and a lamp's glow may spill into the gutter.
- **Line** (`.empty-line`): Body (15 / 400), `--ink-soft`, one or two short sentences, about 12 words: what is not
  there yet, and how it comes.
- **Alignment**: centred in the middle of the view, in every view: the drawing's ink (not its canvas: `inkCols()` gives
  `--ink-shift`, in whole pixels so the lamps stay sharp) and the line, centred text under 68ch, on the middle of the block
  that holds them across; down, the block grows to the height the window leaves under what stands above it (never so
  far that the page scrolls for it; on a phone, where the header takes most of the screen, 260 px) and the view stands in
  the middle of its free height (what the boxes before it leave). In one panel among others (Activity's tokens) the
  panel keeps its own height. The visual tests measure both in every view, width and theme. The block that holds an
  empty view has the class `empty-holder`: the rule that stretches it names that class before `:has(> .empty-view)`,
  never a bare `:has()`, which makes every element of the page a subject and costs CPU on each change anywhere. A new
  holder gets the class, and the visual tests fail on an empty view whose block is not a flex column.
- **Spacing**: every canvas is its ink plus 14 px of air above and below (`AIR`); the line 12 under the canvas. There is no
  fixed distance to the title above it: the centre decides.
- **At most one action** under the line, only where the next step is outside the view: Repos, **Add repo
  folders…** (Settings at Repo folders); Team, the link to bulbboard.com. The one exception is Agent notes, whose
  list keeps its two ways to add a note (Add a guardrail yourself, Start a review), across the whole width. A view's own primary button (New task,
  New idea) stays where it is and is not repeated.
- **What leaves with it**: what would only count or filter nothing. A lede of zeros, counts, a repo filter, a
  search, a heading or caption with nothing under it; Repos with no repo has no board of lamps in any view.

| View | Drawing | When |
| --- | --- | --- |
| Tasks | The plan line, To do, In progress and Done as stations, each column dotted below | No task (a session no task has is not on the board) |
| Inbox | Four sessions' dotted lines meet at a junction and run in to the exchange | No call, nothing blocking, no notice, no decision to confirm |
| Agent notes | A page written line by line: the first line there, the rest dotted | No finding, guardrail or review; the two ways to add one stay under it |
| Agent notes, Waiting for you | The notes' page written to its end: every line solid, every station passed, Bulbboard's lamp lit at its end | Nothing waits for the person while other tabs have notes (filtered to nothing: the sentence, no drawing) |
| Roadmap | A line built to its first station, planned on to the later ones | No idea |
| Decisions | A circle line the orchestrator comes back round | No decision, retired ones included |
| Activity | A week's time line, a dotted column over each day, all one height | No token counted; no lede of zeros while no session runs; Tokens per repo waits for the first |
| Repos | The board with its sockets and no lamp, wired to the exchange | The scan found no repo |
| Agents, Skills | The exchange's hub, dotted lines out to the agents it can call | The tab has no agent or skill; the tabs stay |
| Team | Trunks between your lit exchange and your team's unlit ones | Always, while no Team module fills the slot |

| State | Look |
| --- | --- |
| Empty | The drawing and the line, and the one action where there is one |
| One item arrives | The empty view goes and the view's own convention takes over |
| Filtered to nothing | No drawing: the view's sentence ("No agents match …"); the drawing is for nothing yet, not for nothing found |
| Hover, pressed, focus | None of its own; its one action has the [button's](#buttons) |
| Phone | The same drawing at the same size, under the view's title |

## Words

- **Short sentences.** One sentence per item, about 12 words or fewer, saying what it does or what is wrong
  and what to do: "Reviews cannot start until you trust it." A lede is one sentence of counts: "36 servers: 14 do
  not work, 22 do."
- **Sentence case** for everything written: titles, buttons, labels. Upper case only where CSS sets it on a
  section label or a kicker; the text itself is in sentence case.
- **The lamps' words**, in lower case beside the lamp, the ones `SESSION_WORDS` in `public/dom.js` defines:
  working, calling, idle, on hold, plan limit, API error, stopped, unknown, no session, ok, needs you, failed,
  quiet. A new state adds its word there first, and here (`test/lamp-states.test.ts` keeps the two in step). Words of their own for a kind of item, in the same voice: done, not signed in,
  allowed, held off, connected, trusted, not trusted, refused, worth a look, checking.
- **The telephone words** of the [glossary](glossary.md): Calls for you, No calls for you, Calling, On hold,
  Answer, Trunks. The page says "you" and "session", never "operator" or "line".
- **Buttons** are verbs that say what happens; the result says the same verb.
- **Numbers** in figures: "14", not "fourteen". Counts sit beside their noun.
- **Not on the page** ([no walls of text](#no-walls-of-text)): paths, commands, config keys, diffs, stack traces. An error says what failed and
  what to do, without apology.

## Layout

Three widths every view is judged at. The page never scrolls sideways at any of them.

| Width | Frame | Tiles | Calls for you |
| --- | --- | --- | --- |
| 1440 | The rail down the left (216 px, from 1200 px up), the view beside it; `--gutter` 32 | Three columns of 300 px or more, even rows | Beside the orchestrator in the Now strip |
| 390 | The tab bar at the foot (Now, Tasks, Inbox, Terminal, More; 760 px and below); `--gutter` 16 | One column, each tile its own height | A compact card that sticks under the top, the lamp medium |
| 320 | As at 390 | One column; a long name breaks after its colons | As at 390; the meta line is cut at its end |

- Breakpoints: 760 px (phone: the tab bar, one column), 1200 px (the rail). Under 1200 px the toolbar is on
  top (`--toolbar-height`, 56 px); with the rail it is 0, so what sticks under the toolbar sticks to the top. The middle panel of a wide page
  also follows its own width (`@container middle`, 580 px), so a narrow panel lays out as a phone.
- Content is left aligned. A view's text keeps to 68 characters a line or fewer.
- Touch: on a coarse pointer every control is 40 px or more, a primary one 44.

## Changing the system

- **A new token**: in `public/palette.css` (both themes and the dock where it differs), then a row here. The
  tests fail until it is named here.
- **A new lamp look**: the lamp block, `LampLook`, `SESSION_WORDS`, then the looks table here. The tests fail
  until it is named here. A fifth look needs a decision: four is the most a person can tell apart at a glance.
- **A new pattern or component**: its anatomy and every state here, in the same change.
- **A new view or a redesign**: [mockups first](#mockups-first), on the real stylesheets, at 1440 and 390 px in both
  themes, reviewed by the design-principal seat against this page, then accepted.
- **A change that breaks a rule here**: a decision first, then the rule here, then the page.

## Where the page departs from this today

Known gaps between the page and this system. Each is a finding until fixed; fix one where a change touches it,
and strike it here in the same change.

- **Colours written out in `styles.css`**: plum text `#2a1530` on the filled button and the view count, the
  filled button's hover `#ffe1ad`, `#fbefe4` twice, the gold wash of a repo a jump landed on. They belong in `palette.css` as tokens
  (`test/palette-css.test.ts` checks only custom properties, so it does not see them).
- **The switch is peach when on**, its focus ring peach too, and it reads `--busy-bg`, a token the palette does not define; this page and its
  own comment say lit gold ([gold for what works](#gold-for-what-works)).
- **No pressed state**: `styles.css` has no `:active` rule, so a touch screen gets no feedback before the
  action lands. The switch and the step rail have no hover either.
- **The outlined button's border** (`--mauve`) is 2.4:1 on `--panel` in the dark theme, under the 3:1 a
  control's boundary needs; its label carries it. Its hit area is about 24 px tall on a phone.
- **Sizes off the scale**: type at 10, 11.5, 16, 17, 18 and 19 px; radii of 4, 8, 9, 14 and 20 px.
