// bulbboard agents / skills print the matrix as text; this is that text, from a matrix made by hand.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Matrix, MatrixRow } from '../src/agentMatrix.ts';
import { formatMatrix } from '../src/agentMatrixText.ts';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const DAY = 86_400_000;
const columns: Matrix['columns'] = [
  { id: 'orchestrator', label: 'Orchestrator', kind: 'orchestrator' },
  { id: '/h/app', label: 'app', kind: 'repo' },
  { id: '/h/site', label: 'site', kind: 'repo' },
  { id: '/h/idle', label: 'idle', kind: 'repo' },
];
const none = { uses: 0, available: false };
const here = { uses: 0, available: true };
const used = (uses: number) => ({ uses, available: true });
const row = (extra: Partial<MatrixRow> & { name: string }): MatrixRow => ({
  description: '',
  fullDescription: '',
  origin: 'user',
  origins: ['user'],
  originKind: 'user',
  group: 'yours',
  groupWhy: null,
  sources: [],
  files: [],
  model: null,
  tools: null,
  total: 0,
  elsewhere: 0,
  lastUsed: null,
  cells: [none, none, none, none],
  ...extra,
});
const matrix: Matrix = {
  kind: 'agents',
  columns,
  rows: [
    row({ name: 'Explore', origin: 'built in', description: 'Read-only search agent.', cells: [used(1), used(7), here, none], total: 8, lastUsed: NOW - 2 * DAY, model: 'haiku', tools: 'Read, Grep' }),
    row({ name: 'council', origin: 'project app', description: 'Project agent of app.', cells: [none, here, none, none] }),
    row({ name: 'old-gone', origin: 'no definition on disk', origins: ['no definition on disk'], cells: [none, none, none, none], elsewhere: 3, total: 3, lastUsed: NOW - 20 * 3_600_000 }),
  ],
};
const scan = { files: 12, filesRead: 2, bytesRead: 3_500_000, windowDays: 30, ms: 41 };
const lines = (text: string) => text.split('\n');

describe('formatMatrix', () => {
  it('prints a row per agent with a column per repo: uses, 0 where defined but unused, a dash where not available', () => {
    const text = formatMatrix(matrix, scan, { now: NOW });
    const explore = lines(text).find((l) => l.startsWith('Explore'))!;
    const council = lines(text).find((l) => l.startsWith('council'))!;
    assert.match(explore, /^Explore\s+built in\s+1\s+7\s+0\s+—\s+8\s+2d ago\s+Read-only search agent\.$/);
    assert.match(council, /^council\s+project app\s+—\s+0\s+—\s+—\s+0\s+never\s+Project agent of app\.$/);
  });

  it('names the columns in a header, and drops a repo column where nothing is available or used', () => {
    const text = formatMatrix({ ...matrix, columns: columns }, scan, { now: NOW });
    const header = lines(text).find((l) => l.startsWith('AGENT'))!;
    assert.match(header, /^AGENT\s+FROM\s+Orchestrator\s+app\s+site\s+elsewhere\s+USES\s+LAST USED\s+RESPONSIBLE FOR$/);
    assert.ok(!header.includes('idle'));
  });

  it('shows uses in folders that are no column in their own column, only when there are any', () => {
    assert.match(formatMatrix(matrix, scan, { now: NOW }), /elsewhere/);
    const without = { ...matrix, rows: matrix.rows.slice(0, 2) };
    assert.ok(!formatMatrix(without, scan, { now: NOW }).includes('elsewhere'));
  });

  it('says when it was last used in days, hours or never', () => {
    const text = formatMatrix(matrix, scan, { now: NOW });
    assert.match(text, /old-gone.*20h ago/);
    assert.match(text, /council.*never/);
    assert.match(formatMatrix({ ...matrix, rows: [row({ name: 'x', total: 1, lastUsed: NOW - 1000, cells: [used(1), none, none, none] })] }, scan, { now: NOW }), /x\s.*just now/);
  });

  it('adds model and tools with details, and leaves them out otherwise', () => {
    assert.ok(!formatMatrix(matrix, scan, { now: NOW }).includes('Read, Grep'));
    const text = formatMatrix(matrix, scan, { now: NOW, details: true });
    assert.match(text, /Explore.*haiku.*Read, Grep/);
  });

  it('prints only the used rows when asked', () => {
    const text = formatMatrix(matrix, scan, { now: NOW, usedOnly: true });
    assert.ok(text.includes('Explore') && text.includes('old-gone'));
    assert.ok(!text.includes('council'));
  });

  it('explains the cells and tells how the scan went', () => {
    const text = formatMatrix(matrix, scan, { now: NOW });
    assert.match(lines(text)[0]!, /Agents.*last 30 days/);
    assert.match(text, /— not available there/);
    assert.match(text, /0 defined there, not used/);
    assert.match(text, /12 transcripts, 2 read \(3\.5 MB\) in 41 ms/);
  });

  it('keeps a long description to one short line, and strips control characters from anything it prints', () => {
    const evil = { ...matrix, rows: [row({ name: 'bad\u001b[31mname', description: 'x'.repeat(300), cells: [here, none, none, none] })] };
    const text = formatMatrix(evil, scan, { now: NOW });
    assert.ok(!/[\x00-\x08\x0b-\x1f\x7f]/.test(text), 'no control characters but the line breaks');
    assert.ok(lines(text).every((l) => l.length < 200));
  });

  it('says so when there is nothing to show', () => {
    const text = formatMatrix({ ...matrix, rows: [] }, scan, { now: NOW });
    assert.match(text, /Nothing defined or used/);
    assert.match(formatMatrix(matrix, scan, { now: NOW, usedOnly: true }).split('\n')[0]!, /Agents/);
    const none = formatMatrix({ ...matrix, rows: matrix.rows.slice(1, 2) }, scan, { now: NOW, usedOnly: true });
    assert.match(none, /Nothing used/);
  });

  it('titles a skills matrix as skills', () => {
    const text = formatMatrix({ ...matrix, kind: 'skills' }, scan, { now: NOW });
    assert.match(lines(text)[0]!, /^Skills/);
    assert.ok(lines(text).some((l) => l.startsWith('SKILL')));
  });
});
