# The lamp component

Every lamp of the page, a session's, a mark's, the version chip's, a view's dot in the nav, the loading screen's and the
page that cannot load, is one component: the
`.lamp` block of `public/styles.css`, drawn by the one helper `lamp()` in `public/dom.js`. The lamps differ in size
and in state, in nothing else. The four looks (Working, Calling, Fails, Quiet) are in [features.md](features.md#the-lamps);
this page is the geometry, so a lamp is the same shape at every size.

## The size table

A lamp is its **face** (`--size`, the box) and a **ring** round it (`--ring`, a band outside the box). The **outer**
size is the face plus the ring on both sides. Every number is a whole CSS pixel, so it is a whole device pixel at
device pixel ratio 1 and 2 alike, and the face and the ring are centred on the same point. The ring is 2 px at every
size; a size changes the face and nothing else.

| Size | Token | Face | Ring | Outer | Class |
| --- | --- | --- | --- | --- | --- |
| normal | `--lamp-size-normal` | 18 px | 2 px | 22 px | `.lamp` |
| medium | `--lamp-size-medium` | 14 px | 2 px | 18 px | `.lamp.medium`, or `--size: var(--lamp-size-medium)` |
| small | `--lamp-size-small` | 12 px | 2 px | 16 px | `.lamp.small` |
| tiny | `--lamp-size-tiny` | 8 px | 2 px | 12 px | `.lamp.tiny` |

The tokens are in `public/palette.css` (`--lamp-size-*` and `--lamp-ring`), the outer sizes are computed from them
(`--lamp-outer-*`). A new size is a new row here, a token there and a row in `COMPONENT_SIZES` of
`test/visual/lamp-size.spec.ts`; nothing else changes.

Why small is 12 px with a 2 px ring and not the 10 px with 1.5 px it was: 1.5 px is no whole pixel, so the ring was
drawn 1 px thick on one side and 2 px on the other, and the face (10 px) sat in it off centre. 12 + 2 × 2 = 16 is
even all the way, and 16 px is also the Calling lamp of the loading board (a face of 10 px, a gap of 1 px and a ring
of 2 px), so the board's lamps and the small lamps are the same size. The cost is 3 px more in the dense lists
(a small lamp was 13 px outside).

## Where each size is used

| Size | Where |
| --- | --- |
| normal | the session lamp of a repo row, the orchestrator's state, the jack sockets of the Now strip (a call, a problem, "nothing needs you"), the repo header, the orchestrator board's state |
| medium | the Now strip's call on a phone (`.now-call .lamp`, the medium size in a window up to 760 px wide, and in a middle panel up to 580 px wide) |
| tiny | the dot beside a view in the nav (`.view-dot`, drawn by `navDot` in `public/app.js`): Working while sessions run, Calling for a problem, hidden while a view has nothing to say, so Quiet is never shown |
| small | the Mac app's menu bar lamp (drawn by `mac/Bulbboard.swift` from these tokens, [mac-app.md](mac-app.md)), and every lamp inside a line of text: session rows and chips, Activity, Tasks, Health and its checks, the setup guide, the team preview, the command palette, the legend "What the lamps mean", the steps of an update on the loading screen, the version chip in the toolbar, and every lamp of the loading screen's board |

## The face of each look

One rule for every size, so the lamp has its centre in the middle:

- **Quiet** is a gradient centred on the face (`--lamp-off-hi` to `--lamp-off-lo`) with a dent, a symmetric inner
  shadow, and the ring in `--lamp-off-ring`. No highlight off to one side.
- **Working** and **Calling** are gradients centred the same way (`--lamp-busy-face`, `--lamp-call-face`).
- **Calling** keeps 1 px between its face and its ring, so a lamp that waits for you is a ring apart from its face
  whatever the size. Its ring is the border of its `::after`, which rides on the lamp's own layer; the pulse is the
  lamp's opacity alone (a box-shadow or an outline would be painted again on every frame).
- A lamp of the small and the tiny size has no glow; the bigger ones have a glow that is no part of their size.

## The loading screen's board

The board of the screen shown while Bulbboard does not run or the page has an error is a grid of small lamps, drawn
by `lamp()` like any other, one lamp per socket: Quiet while Bulbboard is not running or the page has no link,
Calling on an error. Its numbers come from the component, not from a copy:

- **Pitch** (the distance between two lamps) is the small lamp's outer size plus 6 px: `--lamp-outer-small + 6px`,
  22 px, 20 px on a phone (the outer size plus 4 px).
- **Dimming** is `--board-dim: 0.55`, on the whole board and not on a lamp, so a Calling lamp's own pulse (its opacity
  going down to 0.4) is multiplied by it. The board is a backdrop for the title, and that is why it is dimmed.
- The sockets behind the lamps are the board's own background (`--board-socket-hi`, `--board-socket-lo`), a dot per
  pitch. They are tokens of their own with their own values in each theme (a shade like an unlit face, on purpose), not
  an alias of a lamp token: the test refuses an alias, so the Quiet face is drawn in the lamp block alone.
- Reduced motion and calm stop its pulse like every other lamp's: it is the same `.lamp` rule.

## The version chip

The chip in the toolbar is a small lamp with the version, a word and a count beside it, in the three looks, as the
other marks (`lampOf` in `public/exchange-lamp.js`): **Working** while an update or a reconnect is under way,
**Calling** only for a failure and for a security release, **Quiet** for everything else, a plain update or a to-do
included, with the word (up to date, update, to do) saying which. It has no looks of its own: the text colours of the
chip are tokens (`--busy-ink`, `--bad-ink`).

## The tiny lamp, the nav dot

The dot beside a view in the nav is the component at its smallest: a face of 8 px and the 2 px ring, 12 px outside, which
is what the old 7 px dot measured with its rings when it called. Smaller was not readable: at 6 px the Calling lamp's
face is 4 px (a ring, a 1 px gap, the face), a speck at device pixel ratio 1. At 8 px Working is a gold face in its edge
and Calling a rose face apart from its ring, both clearly the looks of every other lamp. Quiet is a look the dot can
have (it is the lamp's default) but never shows: a view with nothing to say has no dot (`data-tone` empty hides it),
and the name of the view stands beside it either way.

## The page that cannot load

`src/icloud.ts` is a page of its own (the files a stylesheet would come from may be the ones that cannot be read), so it
carries its styles inline. The lamps' are not a copy: it reads `palette.css` and the lamp block of `styles.css` when the
server starts (`lampStyles`), keeps what it read, and writes both into the page, so its tokens, its pitch (the small
lamp's outer size plus 6 px, 4 px on a phone), its sockets and its pulse are the ones of the loading screen's board.
Its board is small Calling lamps in the component's markup. Only if neither file could ever be read does it show no lamps;
the reason is said all the same. It is the one place a lamp is written as markup and not drawn by `lamp()`: the page has
no script (the files it would load may be the ones that cannot be read), so nothing could call the helper. It writes
what `lamp()` writes (`class="lamp small" data-state="waiting" aria-hidden="true"`), and the test holds that it is that and
nothing else. Every other lamp, the legend "What the lamps mean" included (`drawLegend` in `public/app.js`), is drawn by
`lamp()`; `index.html` has none.

What is not a lamp: the map of the status screen (`.route-out`, `.metro-still .route-out`, `.exchange-ring`), the line that
marks a task waiting for you and the line of an open repo read the two ring colours (`--lamp-call-ring`,
`--lamp-off-ring`) as plain colours of something that speaks in the lamps' colours; the site draws its map the same way
from the same palette, which is why the tokens keep their names. `RING_READERS` in `test/lamp-states.test.ts` names
these places and a new one fails the test until it is named, with its reason here. Nothing else of a lamp's look is read
outside the block, and no token outside the `--lamp-` family is an alias of one.

## Where a lamp stands

Anywhere the layout puts it, a fraction of a pixel included (a line height, a flex centring): both engines round a
box's place to whole device pixels before they paint it, so the lamp is drawn the same wherever it stands. Not under a
transform: a transform is not rounded, and under a translate of a fraction the Calling face's light lands up to 0.7 px
off its ring in WebKit. The Mac app sets no page zoom or magnification (`mac/Bulbboard.swift`) and the page's text
sizes come from px, so nothing there scales a lamp by a fraction. A page that was not reloaded after an update still
shows the lamps of the version it was loaded with: uneven lamps in the app were once that, the small lamps of before
this component (13 px, a 1.5 px ring, lit from the top left), so reload the page before you judge one.

## What the tests hold

- `test/visual/lamp-size.spec.ts`: from pixels, every state is as wide and tall as the others at every size, and the
  face and the ring are concentric (0.5 px) and the ring is as thick at 8 angles as at any other, at device pixel
  ratio 1 and 2 in Chromium, the small lamp also in WebKit. The same measure of the lamps where they stand (the rail's
  Health dot, the version chip, a repo's worktree and shells lamps, the Tasks legend, the Now strip, the loading
  screen's board and steps), moved 0, 0.25, 0.5 and 0.75 px in the layout, in both themes, at 1x and 2x, in Chromium
  and WebKit; none of them stands under a transform.
- `test/lamp-states.test.ts`: nothing in `public/` draws a lamp outside the component, found by pattern and not by
  class name (a round element with a ring band, the Quiet gradient, the pulse, the tokens of a look); only where a lamp
  stands and its `--size` may be set from outside the block. `lamp()` always sets `aria-hidden="true"` (the state is
  said in words beside the lamp), and `index.html` writes no lamp at all. No mark is exempt: the nav dot is the tiny size, and
  the same test finds a copy in the page that cannot load (its own rules, and its lamps' markup). It refuses an alias of a
  lamp token and a read of one outside the block (but the sizes and the named readers of the two ring colours).
- `test/icloud.test.ts`: the page that cannot load carries the palette and the lamp block of the page's own files, read once
  and kept. `test/e2e/lamps.spec.ts`: every nav dot is a tiny lamp from `lamp()`, shown only when its view has a tone.
- `test/menubar.test.ts`: the menu bar lamp of the Mac app has the three looks and the numbers of this page (its generated
  block equals what `scripts/lamp-tokens.ts` makes from the tokens and the small row of the table above), and drawn at 1x and
  2x it is as wide and tall as the outer size, concentric, with Calling's gap and the ring where the table says.
- `test/lamp-contrast.test.ts` and `test/e2e/motion.spec.ts`: 3:1 contrast of every look at every size in both
  themes, and the motion rules (only the call moves, reduced motion and calm stop it).
