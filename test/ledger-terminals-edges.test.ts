// Token ledger, terminals and the orchestrator brief at their edges. Each case closes a gap that
// scripts/mutation-check.ts found in the tests of those modules.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WebSocket } from 'ws';
import { instructions, prepareWorkspace } from '../src/orchestrator.ts';
import { TerminalManager } from '../src/terminals.ts';
import { TokenLedger } from '../src/tokens.ts';
import { fakePtys, scratch } from './helpers.ts';

const NOW = Date.parse('2026-11-11T12:00:00');
const reply = (id: string, extra: Record<string, unknown> = {}, at = '2026-11-11T09:00:00') =>
  `${JSON.stringify({ type: 'assistant', timestamp: at, message: { id, model: 'claude-opus-5-5-20251101', usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 100 } }, ...extra })}\n`;

function project(files: Record<string, string>): string {
  const dir = scratch(null, 'edges');
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    writeFileSync(path.join(dir, name), text);
  }
  return dir;
}
const today = (days: Awaited<ReturnType<TokenLedger['update']>>) => days.at(-1)!;

describe('TokenLedger edges', () => {
  it('leaves out the model date, user lines, synthetic replies and folders named like transcripts', async () => {
    const dir = project({
      'p/a.jsonl': reply('m1') + reply('m2', { type: 'user' }) + reply('m3', { message: { id: 'm3', model: '<synthetic>', usage: { output_tokens: 99 } } }),
      'p/b.jsonl/c.jsonl': reply('m4'),
    });
    const day = today(await new TokenLedger(dir, 2).update(NOW));
    assert.equal(day.replies, 1);
    assert.deepEqual(day.byModel, { 'opus-5-5': 115 }, 'no -20251101 on the name; cache writes count as input');
  });

  it('counts only assistant lines, also when another line says "assistant" somewhere in it', async () => {
    const dir = project({
      'p/a.jsonl': reply('m1') + reply('m2', { type: 'user', role: 'assistant' }) + reply('m3', { type: 'system', origin: 'assistant' }),
    });
    assert.equal(today(await new TokenLedger(dir, 2).update(NOW)).replies, 1);
  });

  it('does not read a transcript last changed before the window, and drops old replies from memory', async () => {
    const dir = project({ 'p/old.jsonl': reply('old', {}, '2026-11-11T09:00:00') });
    const file = path.join(dir, 'p/old.jsonl');
    const long = new Date(NOW - 10 * 86_400_000);
    utimesSync(file, long, long);
    assert.equal(today(await new TokenLedger(dir, 2).update(NOW)).replies, 0);

    const fresh = project({ 'p/new.jsonl': reply('r1') });
    const ledger = new TokenLedger(fresh, 2);
    assert.equal(today(await ledger.update(NOW)).replies, 1);
    assert.equal(today(await ledger.update(NOW + 5 * 86_400_000)).replies, 0, 'a reply older than the window is forgotten');
  });

  it('reads a file again from the start when it shrank, and not at all when it did not change', async () => {
    const dir = project({ 'p/a.jsonl': reply('r1') + reply('r2') });
    const file = path.join(dir, 'p/a.jsonl');
    const ledger = new TokenLedger(dir, 2);
    assert.equal(today(await ledger.update(NOW)).replies, 2);
    writeFileSync(file, reply('r3'));
    assert.equal(today(await ledger.update(NOW)).replies, 3, 'the shorter file was read from its start');
    appendFileSync(file, reply('r4'));
    assert.equal(today(await ledger.update(NOW)).replies, 4);
    assert.equal(today(await ledger.update(NOW)).replies, 4);
    rmSync(file);
  });
});

function fakeSocket() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  return Object.assign(emitter, { sent, bufferedAmount: 0, send: (text: string) => void sent.push(JSON.parse(text)), close: () => {} });
}
const asWs = (s: ReturnType<typeof fakeSocket>) => s as unknown as WebSocket;

describe('TerminalManager edges', () => {
  it('opens a new terminal for a session whose terminal ended, and does not count ended ones toward the maximum', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 1, home: '/home' });
    const first = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'one' });
    assert.ok('id' in first);
    ptys.spawned[0]!.exit(0);
    const again = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'one' });
    assert.ok('id' in again && again.id !== first.id, 'a new terminal, not the ended one');
    ptys.spawned[1]!.exit(0);
    assert.ok('id' in manager.open({ kind: 'claude', cwd: '/code', label: 'two' }), 'an ended terminal does not take the only seat');
  });

  it('tells a page that connects to an ended terminal that it ended', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 2, home: '/home' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'one' });
    assert.ok('id' in info);
    ptys.spawned[0]!.exit(3);
    const socket = fakeSocket();
    manager.connect(info.id, asWs(socket));
    assert.deepEqual(socket.sent.at(-1), { t: 'x', code: 3 });
  });

  it('writes only messages of type "i" with text, and takes only whole sizes from 2 to 500', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 2, home: '/home' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'one' });
    assert.ok('id' in info);
    const resized: Array<[number, number]> = [];
    ptys.spawned[0]!.resize = (cols: number, rows: number) => void resized.push([cols, rows]);
    const socket = fakeSocket();
    manager.connect(info.id, asWs(socket));
    socket.emit('message', JSON.stringify({ t: 'x', d: 'not input' }));
    socket.emit('message', JSON.stringify({ t: 'i', d: 42 }));
    socket.emit('message', JSON.stringify({ t: 'i', d: 'typed' }));
    assert.deepEqual(ptys.spawned[0]!.writes, ['typed']);
    for (const [cols, rows] of [[80.5, 24], [1, 24], [80, 501], [80, 24]]) socket.emit('message', JSON.stringify({ t: 'r', cols, rows }));
    assert.deepEqual(resized, [[80, 24]]);
  });
});

describe('orchestrator brief edges', () => {
  const brief = { operator: 'ada lovelace', roots: ['/code'], findingsDir: '/f', maxBackground: 4, cli: 'sb', deliveryFlow: 'pull-request' as const };

  it('keeps the rules that stop the orchestrator from approving, merging or answering for you', () => {
    const text = instructions(brief).replace(/\s+/g, ' ');
    assert.match(text, /Never answer a worker's permission prompt for it/);
    assert.match(text, /a review is advice, never ada lovelace's approval/);
    assert.match(text, /Merging a pull request is ada lovelace's: you never merge one/);
    assert.match(text, /Ada lovelace is the only approver/, 'the name is capitalised where a sentence starts');
  });

  it('writes the brief into CLAUDE.md in the orchestrator folder', async () => {
    const dir = scratch(null, 'edges');
    await prepareWorkspace(dir, brief);
    assert.match((await import('node:fs')).readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8'), /^# Bulbboard orchestrator/);
  });
});
