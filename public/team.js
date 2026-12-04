// @ts-check
// The Team slot: the one place the open Bulbboard shows anything about Bulbboard Team (docs/modules.md).
// Paid team features live in a closed module that fills this slot (a module whose id is `team` adds a section
// `team`, which replaces this one while it is installed). With no module, the section is the Team empty view: its
// drawing (trunks between your exchange and your team's, public/empty.js), one line and one link to bulbboard.com.
// The setting "Hide Team offers" takes the section and its rail entry away; nothing else on the page changes, and
// nothing in this file checks a licence or locks anything.

import { fill, h } from './dom.js';
import { emptyView } from './empty.js';

export const TEAM_ID = 'team';
export const TEAM_URL = 'https://bulbboard.com';

/** What the placeholder draws: the Team empty view, with the link under its line. */
function placeholder() {
  return emptyView(TEAM_ID, { action: h('a', { class: 'team-link', href: TEAM_URL, target: '_blank', rel: 'noopener' }, 'Learn more at bulbboard.com') });
}

/** The placeholder section, for sections.register. It draws once and leaves what is there alone while it stays. */
export function teamPlaceholder() {
  /** @type {HTMLElement | null} */
  let drawn = null;
  return {
    id: TEAM_ID,
    name: 'Team',
    key: null,
    badge: /** @type {null} */ (null),
    order: 60,
    placeholder: true,
    /** @param {HTMLElement} el */
    render(el) {
      if (drawn && el.firstChild === drawn) return;
      drawn = placeholder();
      fill(el, drawn);
    },
  };
}

/**
 * Keeps the placeholder in the registry unless "Hide Team offers" is on. Call it with each new state's
 * setting; it changes the registry only when the setting changed.
 * @param {{ register: (s: any) => () => void }} sections
 * @returns {(hide: boolean) => void}
 */
export function teamOffers(sections) {
  /** @type {(() => void) | null} */
  let remove = null;
  return (hide) => {
    if (hide && remove) {
      remove();
      remove = null;
    } else if (!hide && !remove) {
      // Registering redraws the page, which asks again before register returns: say it is done first.
      remove = () => {};
      remove = sections.register(teamPlaceholder());
    }
  };
}
