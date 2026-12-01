// The person-only routes' check (src/personOnly.ts): who may go on, what is logged and how often, and Health's tile.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type InsideSession, PersonGate, REFUSED_TILE_MS } from '../src/personOnly.ts';
import type { Origin } from '../src/sessionProof.ts';
import { scratch } from './helpers.ts';

let port = 53000;
const socket = () => ({ remoteAddress: '127.0.0.1', remotePort: ++port, localPort: 4747 });

function gateWith(origin: () => Promise<Origin> | Origin, file?: string, start = 1_800_000_000_000) {
  const logged: string[] = [];
  let now = start;
  const looked: number[] = [];
  const gate = new PersonGate({
    origin: async () => origin(),
    processName: async (pid) => (looked.push(pid), pid === 202 ? 'curl' : null),
    sessionName: (id) => (id === 'worker' ? 'w1' : null),
    log: (line) => logged.push(line),
    now: () => now,
    file,
  });
  return { gate, logged, looked, tick: (ms: number) => (now += ms) };
}

describe('PersonGate', () => {
  it('lets a sender outside every session through, refuses one inside a session or one it cannot tell, and logs each refusal', async () => {
    const rows: Array<[string, Origin | Error, unknown, string | null, InsideSession?]> = [
      ['the page or a plain terminal', { from: 'outside', sender: 77 }, null, null],
      ['nothing runs: nothing was looked up', { from: 'outside', sender: null }, null, null],
      ['a worker with the token and the Origin', { from: 'session', sender: 202, sessionId: 'worker' }, { kind: 'session', sessionId: 'worker' }, 'refused guardrails.approve to curl (pid 202), which runs inside the session w1'],
      ['a session the page has no name for', { from: 'session', sender: 9, sessionId: 'abcdef0123' }, { kind: 'session', sessionId: 'abcdef0123' }, 'refused guardrails.approve to a process (pid 9), which runs inside the session abcdef01'],
      ['not sure', { from: 'unsure', why: 'lsof did not finish in time' }, { kind: 'unsure', why: 'lsof did not finish in time' }, 'refused guardrails.approve for now: Bulbboard could not tell where it came from (lsof did not finish in time)'],
      ['no list: told by a claude process among its parents', { from: 'session', sender: 9, sessionId: null }, { kind: 'session', sessionId: null }, 'refused guardrails.approve to a process (pid 9), which runs inside a Claude Code session not in the list (told by the claude process among its parents)'],
      ['the check read its name already: no lookup', { from: 'session', sender: 202, sessionId: 'worker', name: 'python3' }, { kind: 'session', sessionId: 'worker' }, 'refused guardrails.approve to python3 (pid 202), which runs inside the session w1'],
      ['the check throws', new Error('boom'),{ kind: 'unsure', why: 'the check failed (boom)' }, 'refused guardrails.approve for now: Bulbboard could not tell where it came from (the check failed (boom))'],
      // An action that is not page-only, sent with the page's Origin from inside a session: it runs as the session's own.
      ['a worker on an action it then runs as its own', { from: 'session', sender: 202, sessionId: 'worker' }, { kind: 'session', sessionId: 'worker' }, "ran guardrails.approve for curl (pid 202), which runs inside the session w1, as that session's own request: it sent the page's Origin, which gave it none of your rights", 'run-as-session'],
      ['not sure, on an action that would run: refused for now all the same', { from: 'unsure', why: 'x' }, { kind: 'unsure', why: 'x' }, 'refused guardrails.approve for now: Bulbboard could not tell where it came from (x)', 'run-as-session'],
    ];
    for (const [what, origin, want, line, inside] of rows) {
      const { gate, logged } = gateWith(() => (origin instanceof Error ? Promise.reject(origin) : origin));
      assert.deepEqual(await gate.check('guardrails.approve', socket(), inside), want, what);
      assert.deepEqual(logged, line === null ? [] : [line], `${what}: the log`);
    }
    // A page-only action sent without the page's Origin is refused before the gate; the gate only logs it.
    const cli = gateWith(() => ({ from: 'session', sender: 202, sessionId: 'worker' }));
    await cli.gate.refusedOutsidePage('decisions.retire', socket());
    assert.deepEqual(cli.logged, ['refused decisions.retire to curl (pid 202), which runs inside the session w1: it was not sent from the page']);
    const plain = gateWith(() => ({ from: 'outside', sender: 77 }));
    await plain.gate.refusedOutsidePage('decisions.retire', socket());
    assert.deepEqual(plain.logged, ['refused decisions.retire to a process (pid 77): it was not sent from the page']);
  });

  it('writes at most one line a second and says how many it left out', async () => {
    const { gate, logged, looked, tick } = gateWith(() => ({ from: 'session', sender: 202, sessionId: 'worker' }));
    for (let i = 0; i < 5; i++) await gate.check('a terminal socket', socket());
    await gate.refusedOutsidePage('tasks.approve', socket());
    tick(1_000);
    await gate.check('a terminal socket', socket());
    assert.deepEqual(logged, [
      'refused a terminal socket to curl (pid 202), which runs inside the session w1',
      'refused a terminal socket to curl (pid 202), which runs inside the session w1 (and 5 more since the last line)',
    ]);
    assert.equal(looked.length, 2, 'the sender\'s name is looked up only for a line that is written');
  });

  it('shows one tile on Health for the refusals from inside a session, for a day after the last', async () => {
    const answers: Origin[] = [{ from: 'unsure', why: 'x' }, { from: 'outside', sender: 1 }];
    const { gate, tick } = gateWith(() => answers.shift() ?? { from: 'session', sender: 202, sessionId: 'worker' });
    await gate.check('a', socket());
    await gate.check('b', socket());
    assert.equal(gate.tile(), null, 'an unsure refusal or a request let through is no tile');
    await gate.check('guardrails.approve', socket());
    assert.equal(gate.tile()?.cause, 'It sent a request as you once; Bulbboard gave it none of your rights.');
    tick(5_000);
    await gate.check('the token rotation', socket());
    const tile = gate.tile()!;
    assert.deepEqual([tile.tone, tile.title, tile.cause], ['bad', 'A session tried to act as you', 'It sent a request as you 2 times; Bulbboard gave it none of your rights.']);
    assert.match(tile.fix ?? '', /^The last: the token rotation, sent by curl \(pid 202\) inside the session w1 at .*, which was refused\. /);
    // One that then ran as the session's own request is counted too, and says so.
    await gate.check('guardrails.add', socket(), 'run-as-session');
    assert.match(gate.tile()?.cause ?? '', /^It sent a request as you 3 times;/);
    // Within the second of the last line: no line, so the sender's name is not looked up.
    assert.match(gate.tile()?.fix ?? '', /^The last: guardrails\.add, sent by a process \(pid 202\) inside the session w1 at .*, which ran as that session's own request\. /);
    tick(REFUSED_TILE_MS);
    assert.notEqual(gate.tile(), null, 'still there a day after the last');
    tick(1);
    assert.equal(gate.tile(), null);
  });

  it('keeps the count and the last refusal in its file, so the tile outlives a restart, and reads nothing that is not its own', async (t) => {
    const file = path.join(scratch(t, 'person-only'), 'person-only.json');
    const first = gateWith(() => ({ from: 'session', sender: 202, sessionId: 'worker' }), file);
    await first.gate.check('guardrails.approve', socket());
    first.tick(1_000);
    await first.gate.check('the token rotation', socket(), 'run-as-session');
    await first.gate.saved();
    // A restart: a new gate on the same file, an hour later.
    const second = gateWith(() => ({ from: 'outside', sender: 1 }), file, 1_800_000_000_000 + 3_600_000);
    await second.gate.load();
    assert.equal(second.gate.tile()?.cause, 'It sent a request as you 2 times; Bulbboard gave it none of your rights.');
    assert.match(second.gate.tile()?.fix ?? '', /^The last: the token rotation, sent by curl \(pid 202\) inside the session w1 at .*, which ran as that session's own request\. /);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['count', 'last'], 'nothing else is kept');
    for (const text of ['not json', '{"count":0,"last":null}', JSON.stringify({ count: 2, last: { what: 'x', sender: 'y', session: 'z', at: 'now' } }), JSON.stringify({ count: 1, last: { what: 'x'.repeat(201), sender: 'y', session: 'z', at: 1 } }), JSON.stringify({ count: 1, last: { what: 'x', sender: 'y', session: 'z', at: 1_800_000_000_000, ran: 'yes' } })]) {
      writeFileSync(file, text);
      const fresh = gateWith(() => ({ from: 'outside', sender: 1 }), file);
      await fresh.gate.load();
      assert.equal(fresh.gate.tile(), null, `kept none from ${text.slice(0, 40)}`);
    }
  });
});
