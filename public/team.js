// @ts-check
// The Team slot: the one place the open Bulbboard shows anything about Bulbboard Team (docs/modules.md).
// Paid team features live in a closed module that fills this slot (a module whose id is `team` adds a section
// `team`, which replaces this one while it is installed). With no module, the section is a blurred preview of
// a team board drawn from made-up names, and one line and one link to bulbboard.com. The setting "Hide Team
// offers" takes the section and its rail entry away; nothing else on the page changes, and nothing in this
// file checks a licence or locks anything.

import { fill, h, lamp, lampWord } from './dom.js';

export const TEAM_ID = 'team';
export const TEAM_URL = 'https://bulbboard.com';

/**
 * Made-up people and work, for the preview only: no real names.
 * @type {Array<{ name: string, sessions: Array<[string, import('./dom.js').LampState]>, tasks: string[] }>}
 */
const DEMO = [
  { name: 'Ada', sessions: [['Release notes', 'busy'], ['Billing export', 'waiting']], tasks: ['Review the export schema', 'Update the changelog'] },
  { name: 'Marek', sessions: [['Search index', 'busy']], tasks: ['Fix the pagination bug', 'Add a test for empty results', 'Write the migration'] },
  { name: 'Noor', sessions: [['Onboarding flow', 'idle'], ['Email templates', 'busy']], tasks: ['Check the new copy'] },
  { name: 'Tomas', sessions: [['API limits', 'waiting']], tasks: ['Decide on the rate limit', 'Document the headers'] },
];

/** The blurred board: decoration only, so it is hidden from assistive technology and cannot be focused or clicked. */
function preview() {
  return h(
    'div',
    { class: 'team-preview', 'aria-hidden': 'true', inert: true },
    DEMO.map((p) =>
      h(
        'div',
        { class: 'team-person' },
        h('div', { class: 'team-name' }, p.name),
        p.sessions.map(([title, state]) => h('div', { class: 'team-session', dataset: { state } }, lamp(state, 'small'), h('span', {}, title), h('span', { class: 'mark-word' }, lampWord(state)))),
        p.tasks.map((t) => h('div', { class: 'team-task' }, t)),
      ),
    ),
  );
}

/** What the placeholder draws: the preview, and over it the line and the link. */
function placeholder() {
  return h(
    'div',
    { class: 'team-placeholder' },
    preview(),
    h(
      'div',
      { class: 'team-offer' },
      h(
        'div',
        { class: 'team-card' },
        h('p', { class: 'team-line' }, 'Bulbboard Team puts everyone’s sessions and tasks on one board.'),
        h('a', { class: 'team-link', href: TEAM_URL, target: '_blank', rel: 'noopener' }, 'Learn more at bulbboard.com'),
      ),
    ),
  );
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
