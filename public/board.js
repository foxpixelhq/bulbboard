// @ts-check
// The parts a kanban board of the page is made of, for Tasks now and the Roadmap next: a tile that reads at
// a glance and opens its details, the Done list that shows the newest few, and drag and drop by mouse, touch and
// keyboard. What a move means is the board's own (Tasks: public/task-moves.js); these parts only carry it out.
//
// The drag's contract with the board's markup:
// - a drop zone is an element with data-drop-zone (its id) and data-drop-name (its name, said aloud); with
//   data-drop-ordered its tiles have an order, and a marker shows where a tile would land;
// - a tile that can be dragged is an element with data-drag-item (its id) inside a zone, with a grip (.board-grip)
//   that picks it up from the keyboard and, on a touch screen, is where a finger starts a drag.

import { fill, h } from './dom.js';

/**
 * A tile: its title as the one button that opens the details, the note on at most two lines, the state as a lamp and
 * words, and what is demoted (a repo). With `grip`, a handle that drags it.
 * @param {{ key: string, id: string, title: string, note?: string | null, status: import('./dom.js').Child, aside?: import('./dom.js').Child,
 *   grip?: boolean, help?: string, onOpen: () => void, attrs?: Record<string, unknown> }} tile
 */
export function boardTile({ key, id, title, note = null, status, aside = null, grip = false, help, onOpen, attrs = {} }) {
  return h(
    'li',
    { ...attrs, class: `${attrs.class ?? ''} board-tile`.trim() },
    h(
      'div',
      { class: 'board-tile-head' },
      h(
        'button',
        { type: 'button', class: 'task-open', 'aria-haspopup': 'dialog', dataset: { key: `${key}:open` }, onclick: onOpen },
        h('span', { class: 'task-id' }, id),
        ' ',
        h('span', { class: 'task-title-text' }, title),
      ),
      grip
        ? h('button', {
            type: 'button',
            class: 'board-grip',
            'aria-label': `Move ${id} ${title}`,
            'aria-describedby': help,
            dataset: { key: `${key}:grip` },
          })
        : null,
    ),
    note ? h('p', { class: 'task-note', title: note }, note) : null,
    h('p', { class: 'board-tile-status' }, status, aside ? h('span', { class: 'board-tile-aside' }, aside) : null),
  );
}

/** The filter's two words that are no repo's path: every tile, and the tiles that are in no repo. */
export const REPO_ALL = 'all';
export const REPO_NONE = 'none';

/** @typedef {{ repo?: { name: string, path: string } | null }} Repoed */

/**
 * The repos a board's tiles are in, by name, each once, and whether some tile is in none: what its filter offers.
 * @param {Repoed[]} items
 */
export function repoChoices(items) {
  const byPath = new Map(items.flatMap((i) => (i.repo ? [[i.repo.path, i.repo]] : [])));
  const repos = [...byPath.values()].sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
  return { repos, none: items.some((i) => !i.repo) };
}

/**
 * The repo a board shows: the one chosen while it still has a tile, else every tile.
 * @param {Repoed[]} items
 * @param {string} chosen
 */
export function shownRepo(items, chosen) {
  const { repos, none } = repoChoices(items);
  if (chosen === REPO_NONE) return none && repos.length > 0 ? REPO_NONE : REPO_ALL;
  return repos.some((r) => r.path === chosen) ? chosen : REPO_ALL;
}

/**
 * Whether a tile shows under the repo shown (shownRepo): all of them, the ones in no repo, or one repo's.
 * @param {Repoed} item
 * @param {string} shown
 */
export function inRepo(item, shown) {
  return shown === REPO_ALL || (shown === REPO_NONE ? !item.repo : item.repo?.path === shown);
}

/**
 * The repo filter of a board, one for Tasks and the Roadmap: All, a chip per repo, and No repo where some tile is in none.
 * The one shown is pressed and also said in words, so it shows when it is on. Nothing where no tile is in a repo.
 * `onPick` gets the chip's value (REPO_ALL, REPO_NONE or a path); the board keeps it.
 * @param {HTMLElement} el the group the chips go in
 * @param {{ key: string, items: Repoed[], shown: string, path: (path: string) => string, onPick: (value: string) => void }} filter
 */
export function fillRepoFilter(el, { key, items, shown, path, onPick }) {
  const { repos, none } = repoChoices(items);
  el.hidden = repos.length === 0;
  el.dataset.filtered = String(shown !== REPO_ALL);
  const chip = (/** @type {string} */ value, /** @type {string} */ label, /** @type {string} */ title) =>
    h('button', { type: 'button', 'aria-pressed': String(shown === value), title, dataset: { key: `${key}:${value}` }, onclick: () => onPick(value) }, label);
  const name = shown === REPO_NONE ? 'no repo' : (repos.find((r) => r.path === shown)?.name ?? '');
  fill(
    el,
    chip(REPO_ALL, 'All', 'Every repo'),
    repos.map((r) => chip(r.path, r.name, path(r.path))),
    none ? chip(REPO_NONE, 'No repo', 'What is in no repo') : null,
    shown === REPO_ALL ? null : h('span', { class: 'board-filter-on' }, `Only ${name}`),
  );
}

/** How many finished tiles show before Show all. */
export const NEWEST = 5;

/**
 * The finished tiles: the newest few, and the rest behind a button that says how many there are.
 * @template T
 * `listClass` is the list's own class where it is not a task list (the Decisions page's Retired).
 * @param {{ id: string, name: string, items: T[], tile: (item: T) => Node, expanded: boolean, onToggle: () => void, key: string, empty: string, listClass?: string }} list
 */
export function newestList({ id, name, items, tile, expanded, onToggle, key, empty, listClass = 'task-list' }) {
  const shown = expanded ? items : items.slice(0, NEWEST);
  return [
    h('ul', { class: listClass, id, 'aria-label': name }, shown.length ? shown.map(tile) : h('li', { class: 'task-none' }, empty)),
    items.length > NEWEST ? showAllButton({ id, expanded, onToggle, key, more: `Show all (${items.length})`, less: `Show the newest ${NEWEST}` }) : null,
  ];
}

/**
 * The Show all button of a list that shows part of itself: it says how many are behind it, and whether the list is open
 * (aria-expanded) and which one (aria-controls). Health's Folder trust and Setup use it for the lines that are fine.
 * @param {{ id: string, expanded: boolean, onToggle: () => void, key: string, more: string, less: string }} button
 */
export function showAllButton({ id, expanded, onToggle, key, more, less }) {
  return h('button', { type: 'button', class: 'quiet-button board-more', 'aria-expanded': String(expanded), 'aria-controls': id, dataset: { key }, onclick: onToggle }, expanded ? less : more);
}

/** How near a window edge (px) a dragged tile scrolls the board. */
const EDGE = 56;
/** How far (px) a pointer moves before a press becomes a drag. */
const SLOP = 6;

/**
 * Drag and drop on one board. `root` gives the board's element, which stays while its insides are drawn again.
 * `narrow`: true where the columns stand one under the other, where a pointer only reorders. `check(id, zone)` says
 * whether the item may land in the zone; `drop(id, zone, place)` lands it (the board's own action, refusal or
 * question), `place` being the items it lands between in an ordered zone. `say` speaks in the board's status line.
 * @param {{ root: () => HTMLElement | null, narrow: () => boolean, label: (id: string) => string,
 *   check: (id: string, zone: string) => { ok: true } | { ok: false, why: string },
 *   drop: (id: string, zone: string, place: { before: string | null, after: string | null }) => void,
 *   say: (text: string) => void }} board
 */
export function boardDrag(board) {
  /**
   * The drag under way: the item, its tile, the zone it came from and where it was, the zone and place it is over.
   * @type {null | { id: string, tile: HTMLElement, from: string, fromIndex: number, zone: string, index: number, mode: 'pointer' | 'keyboard',
   *   x0: number, y0: number, x: number, y: number, scroll0: number, scroller: Element, frame: number, said: string }}
   */
  let drag = null;
  /** A press on a tile that becomes a drag once it moves. @type {null | { tile: HTMLElement, x0: number, y0: number, pointerId: number }} */
  let press = null;

  const zones = () => /** @type {HTMLElement[]} */ ([...(board.root()?.querySelectorAll('[data-drop-zone]') ?? [])]);
  const zoneEl = (/** @type {string} */ id) => zones().find((z) => z.dataset.dropZone === id) ?? null;
  /** The tiles of a zone that can be dragged, the dragged one left out. */
  const tilesOf = (/** @type {HTMLElement} */ zone) => /** @type {HTMLElement[]} */ ([...zone.querySelectorAll('[data-drag-item]')]).filter((t) => t !== drag?.tile);

  function scrollerOf(/** @type {Element} */ el) {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const y = getComputedStyle(p).overflowY;
      if ((y === 'auto' || y === 'scroll') && p.scrollHeight > p.clientHeight) return p;
    }
    return document.scrollingElement ?? document.documentElement;
  }

  /** Where it would land: "2 of 4 in To do", or the zone alone where nothing has an order. */
  function where() {
    if (!drag) return '';
    const zone = zoneEl(drag.zone);
    if (!zone) return '';
    const name = zone.dataset.dropName ?? drag.zone;
    if (!('dropOrdered' in zone.dataset)) return `over ${name}`;
    return `${drag.index + 1} of ${tilesOf(zone).length + 1} in ${name}`;
  }

  /** The zone and the marker drawn for where it is now: valid or refused, said in words beside the colour. */
  function paint() {
    for (const z of zones()) {
      delete z.dataset.drop;
      delete z.dataset.dropNote;
    }
    document.querySelectorAll('.board-marker').forEach((m) => m.remove());
    if (!drag) return;
    const zone = zoneEl(drag.zone);
    if (!zone) return;
    const verdict = board.check(drag.id, drag.zone);
    zone.dataset.drop = verdict.ok ? 'valid' : 'refused';
    zone.dataset.dropNote = verdict.ok ? (drag.zone === drag.from ? 'Drop to place it here' : 'Drop to move it here') : 'Cannot move here';
    if (!verdict.ok || !('dropOrdered' in zone.dataset)) return;
    const tiles = tilesOf(zone);
    const marker = h('li', { class: 'board-marker', 'aria-hidden': 'true' });
    const at = tiles[drag.index];
    const last = tiles[tiles.length - 1];
    if (at) at.before(marker);
    else if (last) last.after(marker);
    else zone.prepend(marker);
  }

  /** Says where it is now, unless that was the last thing said. */
  function sayWhere() {
    if (!drag) return;
    const verdict = board.check(drag.id, drag.zone);
    const name = zoneEl(drag.zone)?.dataset.dropName ?? drag.zone;
    const text = verdict.ok ? `${board.label(drag.id)}: ${where()}.` : `${board.label(drag.id)}: cannot move to ${name}.`;
    if (text === drag.said) return;
    drag.said = text;
    board.say(text);
  }

  /** @param {HTMLElement} tile @param {'pointer' | 'keyboard'} mode @param {number} x @param {number} y */
  function pickUp(tile, mode, x = 0, y = 0) {
    const zone = /** @type {HTMLElement | null} */ (tile.closest('[data-drop-zone]'));
    if (!zone) return;
    const id = tile.dataset.dragItem ?? '';
    const from = zone.dataset.dropZone ?? '';
    const index = [...zone.querySelectorAll('[data-drag-item]')].indexOf(tile);
    const scroller = scrollerOf(tile);
    drag = { id, tile, from, fromIndex: index, zone: from, index, mode, x0: x, y0: y, x, y, scroll0: scroller.scrollTop, scroller, frame: 0, said: '' };
    tile.dataset.drag = mode === 'keyboard' ? 'grabbed' : 'lifted';
    paint();
    const keys = mode === 'keyboard' ? ' Up and Down move it, Left and Right change the column, Space drops it, Escape puts it back.' : '';
    drag.said = `Picked up ${board.label(id)}: ${where()}.${keys}`;
    board.say(drag.said);
    if (mode === 'pointer') drag.frame = requestAnimationFrame(edgeScroll);
  }

  function clear() {
    if (!drag) return;
    cancelAnimationFrame(drag.frame);
    delete drag.tile.dataset.drag;
    drag.tile.style.transform = '';
    const was = drag;
    drag = null;
    paint();
    return was;
  }

  function cancel() {
    const was = clear();
    if (was) board.say(`${board.label(was.id)}: put back where it was.`);
  }

  function finish() {
    if (!drag) return;
    const zone = zoneEl(drag.zone);
    const tiles = zone ? tilesOf(zone) : [];
    const ordered = zone ? 'dropOrdered' in zone.dataset : false;
    const place = ordered ? { after: tiles[drag.index - 1]?.dataset.dragItem ?? null, before: tiles[drag.index]?.dataset.dragItem ?? null } : { after: null, before: null };
    const same = drag.zone === drag.from && (!ordered || drag.index === drag.fromIndex);
    const was = /** @type {NonNullable<typeof drag>} */ (clear());
    if (same) board.say(`${board.label(was.id)}: put back where it was.`);
    else board.drop(was.id, was.zone, place);
  }

  /** Follows the pointer: the zone under it (its own on a narrow board) and the place among the zone's tiles. */
  function follow() {
    if (!drag || drag.mode !== 'pointer') return;
    const scrolled = drag.scroller.scrollTop - drag.scroll0;
    drag.tile.style.transform = `translate(${drag.x - drag.x0}px, ${drag.y - drag.y0 + scrolled}px)`;
    const under = /** @type {HTMLElement | null} */ (document.elementFromPoint(drag.x, drag.y)?.closest('[data-drop-zone]') ?? null);
    const zone = board.narrow() ? zoneEl(drag.from) : under && board.root()?.contains(under) ? under : null;
    if (!zone) return;
    const tiles = tilesOf(zone);
    const index = tiles.findIndex((t) => {
      const r = t.getBoundingClientRect();
      return drag && drag.y < r.top + r.height / 2;
    });
    const next = { zone: zone.dataset.dropZone ?? '', index: index === -1 ? tiles.length : index };
    if (next.zone === drag.zone && next.index === drag.index) return;
    Object.assign(drag, next);
    paint();
    sayWhere();
  }

  /** Near the top or bottom of the window the board scrolls, so a tile reaches a place out of sight. */
  function edgeScroll() {
    if (!drag || drag.mode !== 'pointer') return;
    const step = drag.y < EDGE ? -(EDGE - drag.y) / 4 : drag.y > innerHeight - EDGE ? (drag.y - (innerHeight - EDGE)) / 4 : 0;
    if (step) {
      drag.scroller.scrollBy(0, step);
      follow();
    }
    drag.frame = requestAnimationFrame(edgeScroll);
  }

  /** @param {number} by */
  function moveIndex(by) {
    if (!drag) return;
    const zone = zoneEl(drag.zone);
    if (!zone || !('dropOrdered' in zone.dataset)) return board.say(`${board.label(drag.id)}: ${where()}; ${zone?.dataset.dropName ?? 'it'} has no order.`);
    const count = tilesOf(zone).length;
    drag.index = Math.max(0, Math.min(count, drag.index + by));
    drag.said = '';
    paint();
    sayWhere();
  }

  /** @param {number} by */
  function moveZone(by) {
    if (!drag) return;
    const all = zones();
    const at = all.findIndex((z) => z.dataset.dropZone === drag?.zone);
    const next = all[at + by];
    if (!next) return board.say(`${board.label(drag.id)}: ${where()}; no column ${by < 0 ? 'before' : 'after'} it.`);
    drag.zone = next.dataset.dropZone ?? '';
    drag.index = drag.zone === drag.from ? drag.fromIndex : 'dropOrdered' in next.dataset ? tilesOf(next).length : 0;
    drag.said = '';
    paint();
    sayWhere();
  }

  /** @param {KeyboardEvent} e */
  function onKey(e) {
    const grip = /** @type {HTMLElement | null} */ (/** @type {Element} */ (e.target).closest?.('.board-grip') ?? null);
    if (!grip) return;
    const tile = /** @type {HTMLElement | null} */ (grip.closest('[data-drag-item]'));
    if (!tile) return;
    const drop = e.key === ' ' || e.key === 'Enter';
    if (!drag) {
      if (!drop) return;
      e.preventDefault();
      pickUp(tile, 'keyboard');
      return;
    }
    if (drag.mode !== 'keyboard') return;
    const moves = /** @type {Record<string, () => void>} */ ({ ArrowUp: () => moveIndex(-1), ArrowDown: () => moveIndex(1), ArrowLeft: () => moveZone(-1), ArrowRight: () => moveZone(1), Escape: cancel });
    const act = drop ? finish : moves[e.key];
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    act();
  }

  /** @param {PointerEvent} e */
  function onDown(e) {
    if (drag || e.button !== 0) return;
    const target = /** @type {Element} */ (e.target);
    const tile = /** @type {HTMLElement | null} */ (target.closest?.('[data-drag-item]') ?? null);
    if (!tile || !board.root()?.contains(tile)) return;
    // A finger scrolls the page from anywhere on a tile but its grip.
    if (e.pointerType !== 'mouse' && !target.closest('.board-grip')) return;
    press = { tile, x0: e.clientX, y0: e.clientY, pointerId: e.pointerId };
  }

  /** @param {PointerEvent} e */
  function onMove(e) {
    if (press && e.pointerId === press.pointerId && !drag) {
      if (Math.hypot(e.clientX - press.x0, e.clientY - press.y0) < SLOP) return;
      const { tile, x0, y0 } = press;
      press = null;
      pickUp(tile, 'pointer', x0, y0);
    }
    if (!drag || drag.mode !== 'pointer') return;
    e.preventDefault();
    drag.x = e.clientX;
    drag.y = e.clientY;
    follow();
  }

  /** @param {PointerEvent} e */
  function onUp(e) {
    press = null;
    if (!drag || drag.mode !== 'pointer') return;
    if (e.type === 'pointercancel') return cancel();
    finish();
  }

  let attached = false;
  return {
    /** Listens on the board's element and the window, once. */
    attach() {
      const root = board.root();
      if (attached || !root) return;
      attached = true;
      root.addEventListener('keydown', onKey);
      root.addEventListener('pointerdown', onDown);
      // Leaving the grip while it is held from the keyboard puts it back, as Escape does.
      root.addEventListener('focusout', (e) => {
        if (drag?.mode === 'keyboard' && /** @type {Element} */ (e.target).classList?.contains('board-grip')) cancel();
      });
      addEventListener('pointermove', onMove, { passive: false });
      addEventListener('pointerup', onUp);
      addEventListener('pointercancel', onUp);
      addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && drag?.mode === 'pointer') {
          e.preventDefault();
          cancel();
        }
      });
    },
    /** Whether a tile is held: the board is not drawn again under it until it lands. */
    active: () => drag !== null,
    /** Puts a held tile back without a word, before the board under it changes for good. */
    drop: () => void clear(),
  };
}
