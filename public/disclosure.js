// @ts-check
// A folded section: a heading whose button opens and closes what is under it. The Settings dialog is built of them.
// One component for every folded section of the page, so none draws its own: the button says whether it is open
// (aria-expanded) and what it opens (aria-controls), a folded one says in one sentence what is inside, and the arrow is
// the page's own, drawn by styles.css (.disclosure), never the browser's triangle of <details>.

import { h } from './dom.js';

/** @import { Child } from './dom.js' */

/**
 * @param {{ id: string, key?: string, title: string, summary: string, open?: boolean, body: Child, level?: 2 | 3 | 4, onToggle?: (open: boolean) => void }} section
 * `id` names the pieces (<id>-button, <id>-panel) and must be unique on the page; `key` is the section's own name for
 * code and tests (data-section), the id when it is left out; `summary` is the sentence shown while it is folded; `body` is what it holds.
 * @returns {HTMLElement}
 */
export function disclosure({ id, key = id, title, summary, open = false, body, level = 3, onToggle }) {
  const panel = h('div', { class: 'disclosure-body', id: `${id}-panel`, role: 'region', 'aria-labelledby': `${id}-title`, hidden: !open }, body);
  const note = h('span', { class: 'disclosure-summary', id: `${id}-summary`, hidden: open }, summary);
  const button = h(
    'button',
    {
      type: 'button',
      class: 'disclosure-button',
      id: `${id}-button`,
      'aria-expanded': String(open),
      'aria-controls': panel.id,
      onclick: () => {
        const now = button.getAttribute('aria-expanded') !== 'true';
        button.setAttribute('aria-expanded', String(now));
        panel.hidden = !now;
        note.hidden = now;
        onToggle?.(now);
      },
    },
    h('span', { class: 'disclosure-title', id: `${id}-title` }, title),
    note,
  );
  return h('section', { class: 'disclosure', dataset: { section: key } }, h(`h${level}`, { class: 'disclosure-head' }, button), panel);
}

/** Opens a folded section (so its insides can be reached, or scrolled to); one that is open stays as it is. @param {Element | null} section */
export function openDisclosure(section) {
  const button = section?.querySelector(':scope > .disclosure-head > .disclosure-button');
  if (button instanceof HTMLElement && button.getAttribute('aria-expanded') !== 'true') button.click();
}
