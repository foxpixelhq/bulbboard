// Hard rules every state and view of the page keeps, checked in the page itself, and the axe check.
// Each rule has a test of its own in rules.spec.ts that breaks the page on purpose and sees it fail.
//
// - page-scroll: the page never scrolls sideways (scrollWidth <= clientWidth).
// - cut-text: text cut short ends in an ellipsis, and its whole text is in a title or accessible name.
// - outside: no control or label sticks out of the box it belongs to (or off the screen).
// - empty-frame: a list, table or section with nothing in it says so in words; no empty boxes.
// - broken-word: a word inside a chip never breaks across lines ("Workin / g"), and a chip's state label never wraps.
// - bar-controls: in a position:fixed bar and in a row of links, no two controls overlap and no control's text is wider than its box.
// - never-cut: in the orchestrator's band, no text is cut at all, not even with an ellipsis and a title: it
//   holds a few words per box, and its board has the rest.

import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

export type Rule = 'page-scroll' | 'cut-text' | 'outside' | 'empty-frame' | 'broken-word' | 'bar-controls' | 'never-cut';

export interface Problem {
  rule: Rule;
  element: string;
  detail: string;
}

/**
 * The layout rules, run in the page. One function with no outside references, since Playwright sends
 * its source to the browser. Terminal screens (xterm) are left out: their rows are a picture of the
 * terminal, cut where the terminal is.
 */
export function layoutCheck(): Problem[] {
  const problems: Problem[] = [];
  const TOLERANCE = 1;
  const norm = (text: string | null | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();
  const describe = (el: Element) => {
    const role = el.getAttribute('role');
    const label = el.getAttribute('aria-label') ?? el.getAttribute('title');
    const text = norm(label ?? el.textContent);
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${role ? `[role=${role}]` : ''} "${text.length > 70 ? `${text.slice(0, 69)}…` : text}"`;
  };
  const skipped = (el: Element) => Boolean(el.closest('.xterm, [inert]'));
  const visible = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  /** A box that is visually hidden on purpose (the .visually-hidden pattern): one pixel, clipped. */
  const tiny = (r: DOMRect) => r.width <= 1 || r.height <= 1;
  // A modal dialog (the status screen, Settings) makes the rest of the page inert: only it is checked then.
  const scope = document.querySelector('dialog:modal') ?? document.body;
  const all = [...scope.querySelectorAll('*')].filter((el) => !skipped(el) && visible(el));

  // page-scroll
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth) {
    const wide = [...document.body.querySelectorAll('*')]
      .filter((el) => visible(el))
      .filter((el) => el.getBoundingClientRect().right > doc.clientWidth + TOLERANCE)
      .filter((el) => !el.parentElement || el.parentElement.getBoundingClientRect().right <= doc.clientWidth + TOLERANCE)
      .slice(0, 3)
      .map(describe);
    problems.push({ rule: 'page-scroll', element: 'html', detail: `the page scrolls sideways: scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}; widest: ${wide.join(', ') || 'unknown'}` });
  }

  // cut-text: boxes that hold text (no block children) and clip it.
  const INTERACTIVE = 'button, a[href], summary, label, [role=button], [role=tab], [role=link], [role=option], [role=menuitem]';
  for (const el of all) {
    const cs = getComputedStyle(el);
    const clamp = cs.getPropertyValue('-webkit-line-clamp');
    const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
    const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
    if (!clipsX && !clipsY) continue;
    const text = norm(el.textContent);
    if (!text) continue;
    const blockChild = [...el.children].some((c) => !['inline', 'inline-block', 'inline-flex', 'none', 'contents'].includes(getComputedStyle(c).display));
    if (blockChild) continue;
    const rect = el.getBoundingClientRect();
    if (tiny(rect)) continue;
    const cutX = clipsX && el.scrollWidth > el.clientWidth + TOLERANCE;
    const cutY = clipsY && el.scrollHeight > el.clientHeight + TOLERANCE;
    if (!cutX && !cutY) continue;
    const ellipsis = cutX ? cs.textOverflow === 'ellipsis' : clamp !== '' && clamp !== 'none';
    if (!ellipsis) {
      problems.push({ rule: 'cut-text', element: describe(el), detail: `text is cut ${cutX ? 'at the side' : 'at the bottom'} without an ellipsis` });
      continue;
    }
    // The whole text must be somewhere a person can get it: a title (hover) or an accessible name.
    const named = (node: Element | null, depth: number): boolean => {
      if (!node || depth > 4 || node === document.body) return false;
      const own = norm(node.getAttribute('title')) + ' ' + norm(node.getAttribute('aria-label'));
      if (own.includes(text)) return true;
      // A control's accessible name comes from its whole text, cut or not, when no label replaces it.
      if (node.matches(INTERACTIVE) && !node.hasAttribute('aria-label') && !node.hasAttribute('aria-labelledby')) return norm(node.textContent).includes(text);
      return named(node.parentElement, depth + 1);
    };
    if (!named(el, 0)) problems.push({ rule: 'cut-text', element: describe(el), detail: 'text is cut and its whole text is in no title or accessible name' });
  }

  // cut-text, by a box further up: text that runs past an ancestor that clips it, or past the box it
  // belongs to (a row wider than the column it sits in, under the terminal dock beside it). A box that
  // scrolls is no cut, and text that wraps stays in its box; a box's own ellipsis is checked above.
  const CONTAINERS = 'li, td, th, section, article, header, nav, form, dialog, aside, main, fieldset, details, [role=listitem], [role=row], [role=cell], [role=group], [role=region], [role=tablist], [role=toolbar], [role=dialog]';
  for (const el of all) {
    const ownText = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && norm(n.textContent));
    if (!ownText) continue;
    const rect = el.getBoundingClientRect();
    if (tiny(rect)) continue;
    for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
      const cs = getComputedStyle(box);
      // Inside a box that scrolls, the text can be scrolled to.
      if ([cs.overflowX, cs.overflowY].some((o) => o === 'auto' || o === 'scroll')) break;
      const clipX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
      const clipY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
      const container = box.matches(CONTAINERS);
      if (!clipX && !clipY && !container) continue;
      const area = box.getBoundingClientRect();
      if (tiny(area)) break;
      const pastX = rect.right > area.right + TOLERANCE || rect.left < area.left - TOLERANCE;
      const pastY = rect.bottom > area.bottom + TOLERANCE || rect.top < area.top - TOLERANCE;
      if ((clipX || clipY) && ((clipX && pastX) || (clipY && pastY))) problems.push({ rule: 'cut-text', element: describe(el), detail: `runs past ${describe(box)}, which cuts it off` });
      else if (!clipX && pastX) problems.push({ rule: 'cut-text', element: describe(el), detail: `runs past the side of ${describe(box)}, over what is beside it` });
      break;
    }
  }

  // never-cut: the orchestrator's band holds a few words per box and never cuts them, with an ellipsis or
  // without: its state, its tasks and its button each fit their box at every width (its board has the rest).
  for (const el of all) {
    if (!el.closest('#orchestrator') || !norm(el.textContent)) continue;
    if (getComputedStyle(el).display === 'inline' || tiny(el.getBoundingClientRect())) continue;
    const over = el.scrollWidth - el.clientWidth;
    if (over > TOLERANCE) problems.push({ rule: 'never-cut', element: describe(el), detail: `${over} px of its text do not fit its box; the orchestrator's band never cuts text` });
  }

  // outside: controls and labels stay inside the box they belong to, and on the screen.
  const CONTROLS = 'button, a[href], input:not([type=hidden]), select, textarea, label, summary, meter, progress, [role=button], [role=tab], [role=link], [role=checkbox], [role=switch], [role=meter], [role=status]';
  const isLabel = (el: Element) => {
    // A pill or badge: a short inline box with its own background or border.
    const cs = getComputedStyle(el);
    if (!['inline-block', 'inline-flex'].includes(cs.display)) return false;
    const filled = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
    const bordered = parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0;
    return (filled || bordered) && norm(el.textContent).length > 0 && norm(el.textContent).length <= 40;
  };
  const clips = (el: Element) => {
    const cs = getComputedStyle(el);
    return cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
  };
  // A bar that scrolls sideways on its own (the tabs of Agent notes on a phone) holds controls past the screen's edge by design.
  const inSideScroller = (el: Element) => {
    for (let up = el.parentElement; up && up !== document.body; up = up.parentElement) if (['auto', 'scroll'].includes(getComputedStyle(up).overflowX)) return true;
    return false;
  };
  for (const el of all) {
    if (!el.matches(CONTROLS) && !isLabel(el)) continue;
    const rect = el.getBoundingClientRect();
    if (tiny(rect)) continue;
    const fixed = getComputedStyle(el).position === 'fixed';
    // The box it belongs to: the nearest container, control (for a label inside one) or clipping box.
    let box: Element | null = el.parentElement;
    while (box && box !== document.body && !box.matches(CONTAINERS) && !box.matches(CONTROLS) && !clips(box)) box = box.parentElement;
    const area = fixed || !box || box === document.body ? { left: 0, top: 0, right: doc.clientWidth, bottom: Infinity } : box.getBoundingClientRect();
    const scroller = box && box !== document.body ? getComputedStyle(box) : null;
    const scrollsX = scroller && ['auto', 'scroll'].includes(scroller.overflowX);
    const scrollsY = scroller && ['auto', 'scroll'].includes(scroller.overflowY);
    const left = scrollsX ? area.left - box!.scrollLeft : area.left;
    const right = scrollsX ? left + box!.scrollWidth : area.right;
    const top = scrollsY ? area.top - box!.scrollTop : area.top;
    const bottom = scrollsY ? top + box!.scrollHeight : area.bottom;
    const out = [
      rect.left < left - TOLERANCE && `${Math.round(left - rect.left)} px past the left`,
      rect.right > right + TOLERANCE && `${Math.round(rect.right - right)} px past the right`,
      rect.top < top - TOLERANCE && `${Math.round(top - rect.top)} px past the top`,
      rect.bottom > bottom + TOLERANCE && `${Math.round(rect.bottom - bottom)} px past the bottom`,
    ].filter(Boolean);
    if (out.length) problems.push({ rule: 'outside', element: describe(el), detail: `${out.join(', ')} of ${box && box !== document.body ? describe(box) : 'the screen'}` });
    else if (!scrollsX && rect.right > doc.clientWidth + TOLERANCE && !el.closest('[style*="overflow"], table') && !inSideScroller(el)) {
      problems.push({ rule: 'outside', element: describe(el), detail: `${Math.round(rect.right - doc.clientWidth)} px off the right of the screen` });
    }
  }

  // bar-controls: in a position:fixed bar and in a row of links (a nav, a tab list, a toolbar, or any box
  // whose children hold two or more links), no two visible controls overlap, and no control's text is wider
  // than its own box. Catches the phone tab bar with six links in five columns.
  const isControl = (el: Element) => el.matches(CONTROLS) && !tiny(el.getBoundingClientRect());
  const groups = new Set<Element>();
  for (const el of all) {
    if (getComputedStyle(el).position === 'fixed' || el.matches('nav, [role=tablist], [role=toolbar]')) groups.add(el);
    const links = [...el.children].filter((c) => visible(c) && (c.matches('a[href], [role=link]') || (c.matches('li') && c.querySelector(':scope > a[href]'))));
    if (links.length >= 2) groups.add(el);
  }
  const reported = new Set<Element>();
  for (const group of groups) {
    // The outermost controls: a control inside another (a label in a button) belongs to that one.
    const controls = [...group.querySelectorAll('*')].filter((el) => !skipped(el) && visible(el) && isControl(el) && !el.parentElement?.closest(CONTROLS));
    if (group.matches(CONTROLS) && !tiny(group.getBoundingClientRect()) && !controls.includes(group)) controls.unshift(group);
    for (let i = 0; i < controls.length; i++) {
      for (let j = i + 1; j < controls.length; j++) {
        const a = controls[i]!;
        const b = controls[j]!;
        if (a.contains(b) || b.contains(a)) continue;
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        const w = Math.min(ra.right, rb.right) - Math.max(ra.left, rb.left);
        const h = Math.min(ra.bottom, rb.bottom) - Math.max(ra.top, rb.top);
        if (w > TOLERANCE && h > TOLERANCE) problems.push({ rule: 'bar-controls', element: describe(a), detail: `overlaps ${describe(b)} by ${Math.round(w)} x ${Math.round(h)} px in ${describe(group)}` });
      }
    }
    for (const control of controls) {
      if (reported.has(control)) continue;
      const box = control.getBoundingClientRect();
      // Text inside a box that cuts it on purpose (an ellipsis, a scroller) is the cut-text rule's: that
      // rule holds it to a title or an accessible name. Only text that spills out loose is counted here.
      const cuts = (node: Node) => {
        for (let el = node.parentElement; el && el !== control.parentElement; el = el.parentElement) {
          const s = getComputedStyle(el);
          if (s.textOverflow === 'ellipsis' || s.overflowX !== 'visible') return true;
        }
        return false;
      };
      let spill = 0;
      const walker = document.createTreeWalker(control, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!norm(node.textContent) || cuts(node)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) if (r.width > 0) spill = Math.max(spill, box.left - r.left, r.right - box.right);
      }
      if (spill > TOLERANCE) {
        reported.add(control);
        problems.push({ rule: 'bar-controls', element: describe(control), detail: `its text is ${Math.round(spill)} px wider than its box (${Math.round(box.width)} px) in ${describe(group)}` });
      }
    }
  }

  // empty-frame: lists, tables and sections show something, and a section more than its heading.
  const hasContent = (el: Element) => {
    if (el.querySelector('img, svg, canvas, meter, progress, input, select, textarea, button, [role=img], [role=meter]')) {
      if ([...el.querySelectorAll('img, svg, canvas, meter, progress, input, select, textarea, button, [role=img], [role=meter]')].some((c) => visible(c) && !tiny(c.getBoundingClientRect()))) return true;
    }
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!norm(node.textContent)) continue;
      const parent = node.parentElement!;
      if (parent.closest('h1, h2, h3, h4, h5, h6') || !visible(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((r) => !tiny(r))) return true;
    }
    return false;
  };
  for (const el of all) {
    if (!el.matches('ul, ol, table, section, article, [role=list], [role=table], [role=region], [role=tabpanel]')) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const rect = el.getBoundingClientRect();
    if (tiny(rect)) continue;
    if (!hasContent(el)) problems.push({ rule: 'empty-frame', element: describe(el), detail: 'shows nothing but a frame or a heading; an empty state says so in words' });
  }

  // broken-word: in a chip (session chips in Repos), no word has its letters on two lines, and the state
  // label (its <em>) stays on one line. A name may be cut with an ellipsis, but never wrapped mid-word.
  for (const chip of all.filter((el) => el.matches('.chip'))) {
    const lineOf = (range: Range) => new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top / 4))).size;
    const walker = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? '';
      for (const word of text.matchAll(/\S+/g)) {
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        if (lineOf(range) > 1) problems.push({ rule: 'broken-word', element: describe(chip), detail: `the word "${word[0]}" breaks across lines` });
      }
    }
    for (const state of chip.querySelectorAll('em')) {
      const range = document.createRange();
      range.selectNodeContents(state);
      if (lineOf(range) > 1) problems.push({ rule: 'broken-word', element: describe(chip), detail: `its state "${norm(state.textContent)}" wraps onto a second line` });
    }
  }
  return problems;
}

export async function layoutProblems(page: Page): Promise<Problem[]> {
  return page.evaluate(layoutCheck);
}

/** One line per problem, for an assertion message. */
export const report = (problems: Problem[]) => problems.map((p) => `  ${p.rule}: ${p.element}: ${p.detail}`).join('\n');

/**
 * axe violations Bulbboard knowingly has for now, by rule and the element's selector. Each one says
 * why it stays and what would fix it; nothing is switched off as a whole.
 */
export const AXE_EXCEPTIONS: Array<{ rule: string; target: RegExp; why: string }> = [];

export interface AxeProblem {
  rule: string;
  impact: string;
  target: string;
  help: string;
}

/**
 * Serious and critical axe violations on the page as it is now, without the named exceptions. axe.run in the page
 * itself (legacy mode): the page has no frames, and the default opens a blank page for every check to merge the
 * frames' results in, which in WebKit on CI cost two to four seconds a view and took a state's walk past its minute.
 */
export async function axeProblems(page: Page): Promise<AxeProblem[]> {
  const results = await new AxeBuilder({ page }).setLegacyMode().withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  return results.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map((n) => ({ rule: v.id, impact: v.impact!, target: n.target.join(' '), help: `${v.help}: ${n.failureSummary?.replace(/\s+/g, ' ') ?? ''}` })))
    .filter((p) => !AXE_EXCEPTIONS.some((e) => e.rule === p.rule && e.target.test(p.target)));
}

export const axeReport = (problems: AxeProblem[]) => problems.map((p) => `  ${p.rule} (${p.impact}) at ${p.target}: ${p.help}`).join('\n');
