// The Agents section's pure parts (public/agents.js): the text filter, the origin chip, the grouping and
// counting of tiles by origin after the filters, the compact usage line on a tile's front and the list of
// columns on its back. Run in Node: none of these touch the DOM.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { availability, cellView, groupRows, hiddenRows, matchesQuery, originChip, originCounts, scopeCounts, usageLine, whereList } from '../public/agents.js';

type Group = 'yours' | 'web' | 'bulbboard' | 'review-role' | 'claude-code' | 'unknown';
interface Cell {
  uses: number;
  available: boolean;
}
interface Row {
  name: string;
  description: string;
  fullDescription: string;
  group: Group;
  sources: Array<{ group: Group; label: string; plugin: { name: string } | null }>;
  total: number;
  elsewhere: number;
  cells: Cell[];
}
type Grouped = { key: string; label: string; rows: Row[] };
type Filters = { usedOnly: boolean; query: string; origin: 'all' | Group; hidden?: string[] };
const matches = matchesQuery as (row: Pick<Row, 'name' | 'description' | 'fullDescription'>, query: string) => boolean;
const chip = originChip as (row: Row) => { group: Group; label: string; detail: string };
const group = groupRows as (rows: Row[], filters: Filters) => Grouped[];
const scope = scopeCounts as (rows: Row[], filters: { query: string; hidden?: string[] }) => { all: number; used: number };
const hiddenOf = hiddenRows as (rows: Row[], hidden: string[]) => Row[];
const counts = originCounts as (rows: Row[], filters: Omit<Filters, 'origin'>) => Record<'all' | Group, number>;
const usage = usageLine as (row: Row, columns: Array<{ label: string }>) => string;
const avail = availability as (row: Row, columns: Array<{ label: string }>) => string;
const where = whereList as (row: Row, columns: Array<{ label: string }>) => Array<{ label: string; uses: number; available: boolean }>;
const view = cellView as (cell: Cell) => { state: string; text: string };

const COLUMNS = [{ label: 'Orchestrator' }, { label: 'app' }, { label: 'site' }, { label: 'Reviews' }];
const none = { uses: 0, available: false };
const here = { uses: 0, available: true };
const row = (name: string, g: Group, label: string, total = 0, extra: Partial<Row> = {}): Row => ({
  name,
  description: `${name} does its job.`,
  fullDescription: `${name} does its job. And the rest of what it says.`,
  group: g,
  sources: g === 'unknown' ? [] : [{ group: g, label, plugin: label.startsWith('plugin ') ? { name: label.slice(7) } : null }],
  total,
  elsewhere: 0,
  cells: [here, here, here, here],
  ...extra,
});

describe('matchesQuery', () => {
  const r = row('code-reviewer', 'yours', 'user', 3, { description: 'Reviews a diff for bugs.', fullDescription: 'Reviews a diff for bugs. And the rest of what it says.' });

  it('lets everything through when the filter is blank', () => {
    assert.equal(matches(r, ''), true);
    assert.equal(matches(r, '   '), true);
  });

  it('looks at the name, the responsibility and the whole description, whatever the case', () => {
    assert.equal(matches(r, 'CODE-rev'), true, 'name');
    assert.equal(matches(r, 'a diff'), true, 'responsibility');
    assert.equal(matches(r, 'rest of what'), true, 'the full description, past the first sentence');
    assert.equal(matches(r, 'payments'), false);
  });

  it('wants every word, in any order', () => {
    assert.equal(matches(r, 'bugs reviewer'), true);
    assert.equal(matches(r, 'bugs payments'), false);
  });
});

describe('originChip', () => {
  it('reads as "Built in · Bulbboard", "Built in · Claude Code", "Yours · repo payments-api": the origin first, then one clean detail', () => {
    assert.deepEqual(chip(row('a', 'yours', 'user')), { group: 'yours', label: 'Yours', detail: '~/.claude' });
    assert.deepEqual(chip(row('a', 'yours', 'project payments-api')), { group: 'yours', label: 'Yours', detail: 'repo payments-api' });
    assert.deepEqual(chip(row('a', 'yours', 'project')), { group: 'yours', label: 'Yours', detail: 'repo' }, 'a repo without a name still reads cleanly');
    assert.deepEqual(chip(row('a', 'web', 'plugin superpowers')), { group: 'web', label: 'From the web', detail: 'superpowers' });
    assert.deepEqual(chip(row('a', 'bulbboard', 'built in')), { group: 'bulbboard', label: 'Built in', detail: 'Bulbboard' });
    assert.deepEqual(chip(row('a', 'bulbboard', 'built in, turned off')), { group: 'bulbboard', label: 'Built in', detail: 'Bulbboard' }, 'turned off is the tile’s mark, not the chip’s');
    assert.deepEqual(chip(row('a', 'review-role', 'review role')), { group: 'review-role', label: 'Built in', detail: 'Bulbboard' });
    assert.deepEqual(chip(row('a', 'review-role', 'your review role')), { group: 'review-role', label: 'Yours', detail: 'review role' });
    assert.deepEqual(chip(row('a', 'claude-code', 'built in')), { group: 'claude-code', label: 'Built in', detail: 'Claude Code' });
    assert.deepEqual(chip(row('a', 'unknown', '')), { group: 'unknown', label: 'Unknown', detail: '' });
  });
});

describe('groupRows and originCounts', () => {
  const rows = [
    row('mine', 'yours', 'user', 2),
    row('explore', 'claude-code', 'built in', 0),
    row('scout', 'web', 'plugin qa', 1),
    row('ledger', 'yours', 'project payments-api', 0),
    row('bulbboard-park-finding', 'bulbboard', 'installed by setup', 4),
    row('staff', 'bulbboard', 'review role', 0),
    row('reviewer', 'review-role', 'review role', 0),
    row('ghost', 'unknown', '', 5),
  ];
  const labels = (groups: Grouped[]) => groups.map((g) => g.label);
  const names = (groups: Grouped[]) => groups.flatMap((g) => g.rows.map((r) => r.name));

  it('groups by origin in a fixed order: yours, from the web, Bulbboard, review roles, Claude Code, unknown', () => {
    assert.deepEqual(labels(group(rows, { usedOnly: false, query: '', origin: 'all' })), ['Yours', 'From the web', 'Bulbboard', 'Review roles', 'Claude Code', 'Unknown']);
  });

  it('leaves out the rows not used in the last 30 days, and the groups that empties', () => {
    const groups = group(rows, { usedOnly: true, query: '', origin: 'all' });
    assert.deepEqual(labels(groups), ['Yours', 'From the web', 'Bulbboard', 'Unknown']);
    assert.deepEqual(names(groups), ['mine', 'scout', 'bulbboard-park-finding', 'ghost']);
  });

  it('shows one origin when one is picked, on top of the other filters', () => {
    assert.deepEqual(names(group(rows, { usedOnly: false, query: '', origin: 'bulbboard' })), ['bulbboard-park-finding', 'staff']);
    assert.deepEqual(names(group(rows, { usedOnly: true, query: '', origin: 'bulbboard' })), ['bulbboard-park-finding']);
    assert.deepEqual(names(group(rows, { usedOnly: false, query: 'staff', origin: 'yours' })), []);
  });

  it('applies the text filter on top of the used filter', () => {
    assert.deepEqual(names(group(rows, { usedOnly: true, query: 'mine', origin: 'all' })), ['mine']);
    assert.deepEqual(group(rows, { usedOnly: true, query: 'ledger', origin: 'all' }), [], 'ledger is unused, so the first filter keeps it out');
  });

  it('keeps the order the server gave inside a group', () => {
    const two = [row('b', 'yours', 'user', 1), row('a', 'yours', 'user', 9)];
    assert.deepEqual(names(group(two, { usedOnly: false, query: '', origin: 'all' })), ['b', 'a']);
  });

  it('counts each origin after the used and text filters, for the origin filter to say', () => {
    assert.deepEqual(counts(rows, { usedOnly: false, query: '' }), { all: 8, yours: 2, web: 1, bulbboard: 2, 'review-role': 1, 'claude-code': 1, unknown: 1 });
    assert.deepEqual(counts(rows, { usedOnly: true, query: '' }), { all: 4, yours: 1, web: 1, bulbboard: 1, 'review-role': 0, 'claude-code': 0, unknown: 1 });
  });
});

describe('hidden names', () => {
  const rows = [row('mine', 'yours', 'user', 2), row('ghost', 'unknown', '', 5), row('spirit', 'unknown', '', 0)];
  const names = (groups: Grouped[]) => groups.flatMap((g) => g.rows.map((r) => r.name));

  it('leaves a hidden name out of the groups and the counts, and lists it for showing again', () => {
    const hidden = ['ghost'];
    assert.deepEqual(names(group(rows, { usedOnly: false, query: '', origin: 'all', hidden })), ['mine', 'spirit']);
    assert.equal(counts(rows, { usedOnly: false, query: '', hidden }).unknown, 1);
    assert.deepEqual(hiddenOf(rows, hidden).map((r) => r.name), ['ghost']);
  });

  it('never hides a row that has a definition, whatever the list says', () => {
    const hidden = ['mine', 'ghost'];
    assert.deepEqual(names(group(rows, { usedOnly: false, query: '', origin: 'all', hidden })), ['mine', 'spirit']);
    assert.deepEqual(hiddenOf(rows, hidden).map((r) => r.name), ['ghost']);
  });
});

describe('scopeCounts', () => {
  const rows = [row('mine', 'yours', 'user', 2), row('idle', 'yours', 'user', 0), row('ghost', 'unknown', '', 5), row('gone', 'unknown', '', 1)];

  it('counts every row and the used ones, for the All and Used in 30 days buttons', () => {
    assert.deepEqual(scope(rows, { query: '' }), { all: 4, used: 3 });
  });

  it('leaves out hidden names and rows the text filter does not match', () => {
    assert.deepEqual(scope(rows, { query: '', hidden: ['gone'] }), { all: 3, used: 2 });
    assert.deepEqual(scope(rows, { query: 'idle' }), { all: 1, used: 0 });
  });
});

describe('the usage on a tile', () => {
  const used = row('a', 'yours', 'user', 27, { cells: [{ uses: 9, available: true }, { uses: 14, available: true }, { uses: 1, available: true }, { uses: 2, available: true }], elsewhere: 1 });

  it('says the uses in 30 days, most first, three columns at most and how many more', () => {
    assert.equal(usage(used, COLUMNS), '27 uses: app 14, Orchestrator 9, Reviews 2, +2 more');
    assert.equal(usage(row('b', 'yours', 'user', 1, { cells: [none, { uses: 1, available: true }, none, none] }), COLUMNS), '1 use: app 1');
    assert.equal(usage(row('c', 'yours', 'user', 0), COLUMNS), 'Not used in the last 30 days');
  });

  it('says where it is available: everywhere, the columns, or nowhere', () => {
    assert.equal(avail(row('a', 'yours', 'user'), COLUMNS), 'Available everywhere');
    assert.equal(avail(row('a', 'yours', 'user', 0, { cells: [none, here, none, none] }), COLUMNS), 'Available in app');
    assert.equal(avail(row('a', 'yours', 'user', 0, { cells: [here, none, here, none] }), COLUMNS), 'Available in Orchestrator, site');
    assert.equal(avail(row('a', 'unknown', '', 2, { cells: [none, { uses: 2, available: false }, none, none] }), COLUMNS), 'Defined nowhere here');
  });

  it('lists on the back every column it was used or is available in, as the rows did, and the uses elsewhere', () => {
    const r = row('a', 'yours', 'user', 4, { cells: [{ uses: 3, available: true }, here, none, { uses: 0, available: false }], elsewhere: 1 });
    assert.deepEqual(where(r, COLUMNS), [
      { label: 'Orchestrator', uses: 3, available: true },
      { label: 'app', uses: 0, available: true },
      { label: 'Elsewhere', uses: 1, available: false },
    ]);
  });
});

describe('cellView', () => {
  it('shows the number of uses', () => assert.deepEqual(view({ uses: 7, available: true }), { state: 'used', text: '7' }));
  it('shows "available" where it is defined and unused', () => assert.deepEqual(view({ uses: 0, available: true }), { state: 'available', text: 'available' }));
  it('shows nothing where it is neither', () => assert.deepEqual(view({ uses: 0, available: false }), { state: 'none', text: '' }));
  it('shows the uses even where nothing defines it there', () => assert.deepEqual(view({ uses: 2, available: false }), { state: 'used', text: '2' }));
});
