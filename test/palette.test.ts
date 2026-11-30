// The ⌘K palette's rules (public/palette.js), in Node: how a query matches a line (case aside, by
// words, prefixes first), the pieces a match lights, the groups in their fixed order (Calls for you, Go to,
// Actions, then one per module) with an empty query showing Calls for you and a short Go to list, how the
// arrow keys, Home and End move, and the registry a module adds its group with.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { createPaletteModules, highlightParts, matchText, MAX_PER_GROUP, moveSelection, paletteResults, SHORT_GO_TO } from '../public/palette.js';

interface Item {
  id: string;
  label: string;
  run: () => void;
}
interface Group {
  id: string;
  label: string;
  module: string | null;
  hits: Array<{ item: Item; ranges: Array<{ start: number; end: number }> }>;
}
const item = (label: string, id = label): Item => ({ id, label, run: () => {} });
const results = (sources: { needs?: Item[]; goTo?: Item[]; actions?: Item[]; modules?: Array<{ module: string; name: string; items: Item[] }> }, query: string): Group[] =>
  paletteResults({ needs: [], goTo: [], actions: [], ...sources }, query);
const labels = (g: Group) => g.hits.map((h) => h.item.label);

describe('matchText', () => {
  it('matches every word of the query, case aside, in any order, and marks where', () => {
    assert.deepEqual(matchText('payments-api', 'PAY'), { score: 0, ranges: [{ start: 0, end: 3 }] });
    assert.deepEqual(matchText('Stop payments-api-webhooks', 'web stop'), { score: 1, ranges: [{ start: 0, end: 4 }, { start: 18, end: 21 }] });
    assert.equal(matchText('Stop payments-api', 'stop billing'), null, 'a word that is not there');
    assert.deepEqual(matchText('anything', '   '), { score: 0, ranges: [] }, 'an empty query matches all');
  });

  it('scores a word that starts the line before one that starts a word, before one inside a word', () => {
    assert.equal(matchText('review the code', 'rev')?.score, 0);
    assert.equal(matchText('Start a review', 'rev')?.score, 1);
    assert.equal(matchText('Preview', 'rev')?.score, 2);
    assert.equal(matchText('fixRevision', 'rev')?.score, 1, 'a capital in a camelCase name starts a word');
    // The first place a word starts wins over an earlier place inside a word.
    assert.deepEqual(matchText('prev rev', 'rev')?.ranges, [{ start: 5, end: 8 }]);
  });

  it('keeps indexes in the line when a letter lowers to two', () => {
    assert.deepEqual(matchText('İstanbul repo', 'repo')?.ranges, [{ start: 9, end: 13 }]);
  });
});

describe('highlightParts', () => {
  it('cuts the line into marked and plain pieces, overlaps merged', () => {
    assert.deepEqual(highlightParts('payments-api', [{ start: 0, end: 3 }]), [
      { text: 'pay', mark: true },
      { text: 'ments-api', mark: false },
    ]);
    assert.deepEqual(highlightParts('abcdef', [{ start: 3, end: 5 }, { start: 1, end: 4 }]), [
      { text: 'a', mark: false },
      { text: 'bcde', mark: true },
      { text: 'f', mark: false },
    ]);
    assert.deepEqual(highlightParts('<b>x</b>', []), [{ text: '<b>x</b>', mark: false }], 'markup in a name is only text');
  });
});

describe('paletteResults', () => {
  const sources = {
    needs: [item('payments-api asks for your permission', 'n1'), item('docs asked you a question', 'n2')],
    goTo: [item('Repos'), item('Tasks'), item('Roadmap'), item('Decisions'), item('Inbox'), item('Activity'), item('Health'), item('Agents'), item('Orchestrator'), item('payments-api', 'repo')],
    actions: [item('Review changes in payments-api…', 'review'), item('Start a worker in payments-api…', 'start'), item('payments-api: stop', 'stop')],
    modules: [{ module: 'notes', name: 'Notes', items: [item('Open note: payments-api cleanup', 'note')] }],
  };

  it('keeps the groups in their order, Calls for you, Go to, Actions, then each module, and leaves out an empty one', () => {
    const groups = results(sources, 'pay');
    assert.deepEqual(groups.map((g) => g.id), ['needs', 'goto', 'actions', 'module:notes']);
    assert.deepEqual(groups.map((g) => g.label), ['Calls for you', 'Go to', 'Actions', 'Notes']);
    assert.deepEqual(groups.map((g) => g.module), [null, null, null, 'notes']);
    assert.deepEqual(results(sources, 'docs').map((g) => g.id), ['needs'], 'only the groups with a line');
    assert.deepEqual(results(sources, 'nothing like it'), []);
  });

  it('puts the best matches first in a group, but keeps the calls oldest first', () => {
    const [needs, , actions] = results(sources, 'pay');
    assert.deepEqual(labels(actions!), ['payments-api: stop', 'Review changes in payments-api…', 'Start a worker in payments-api…'], 'the line that starts with it first, ties in their order');
    const calls = results({ needs: [item('old call from Zed', 'a'), item('Zed again', 'b')] }, 'zed');
    assert.deepEqual(labels(calls[0]!), ['old call from Zed', 'Zed again'], 'oldest first, even when a later one matches better');
    assert.equal(needs!.hits[0]!.ranges[0]!.start, 0);
  });

  it('shows Calls for you and a short Go to list for an empty query, and no actions or modules', () => {
    const groups = results(sources, '');
    assert.deepEqual(groups.map((g) => g.id), ['needs', 'goto']);
    assert.equal(groups[1]!.hits.length, SHORT_GO_TO);
    assert.deepEqual(labels(groups[1]!), ['Repos', 'Tasks', 'Roadmap', 'Decisions', 'Inbox', 'Activity', 'Health', 'Agents']);
    assert.deepEqual(results({ ...sources, needs: [] }, ' ').map((g) => g.id), ['goto']);
  });

  it('shows at most a dozen lines in a group for a query, every call in Calls for you', () => {
    const many = Array.from({ length: 30 }, (_, i) => item(`repo ${i}`));
    const groups = results({ needs: many, goTo: many, actions: many }, 'repo');
    assert.deepEqual(groups.map((g) => g.hits.length), [30, MAX_PER_GROUP, MAX_PER_GROUP]);
  });
});

describe('moveSelection', () => {
  it('moves one with the arrows, round the ends, and to the ends with Home and End', () => {
    assert.equal(moveSelection('ArrowDown', 0, 3), 1);
    assert.equal(moveSelection('ArrowDown', 2, 3), 0);
    assert.equal(moveSelection('ArrowDown', -1, 3), 0);
    assert.equal(moveSelection('ArrowUp', 1, 3), 0);
    assert.equal(moveSelection('ArrowUp', 0, 3), 2);
    assert.equal(moveSelection('Home', 2, 3), 0);
    assert.equal(moveSelection('End', 0, 3), 2);
    assert.equal(moveSelection('a', 0, 3), null, 'other keys type');
    assert.equal(moveSelection('ArrowDown', -1, 0), -1, 'nothing to move to');
  });
});

describe('createPaletteModules', () => {
  it('adds a module’s group, lists them in the order they came, and takes one out again', () => {
    const modules = createPaletteModules();
    let heard = 0;
    modules.subscribe(() => heard++);
    const off = modules.register({ module: 'notes', name: 'Notes', items: () => [] });
    modules.register({ module: 'billing', name: 'Billing', items: () => [] });
    assert.deepEqual(modules.list().map((g: { module: string }) => g.module), ['notes', 'billing']);
    off();
    assert.deepEqual(modules.list().map((g: { module: string }) => g.module), ['billing']);
    assert.equal(heard, 3);
  });

  it('refuses a group without its module, name or items, and a second group of one module', () => {
    const modules = createPaletteModules();
    assert.throws(() => modules.register({ module: '', name: 'X', items: () => [] }), /needs its module/);
    assert.throws(() => modules.register({ module: 'x', name: ' ', items: () => [] }), /needs a name/);
    assert.throws(() => modules.register({ module: 'x', name: 'X' }), /needs an items function/);
    modules.register({ module: 'x', name: 'X', items: () => [] });
    assert.throws(() => modules.register({ module: 'x', name: 'Y', items: () => [] }), /already has a palette group/);
  });
});
