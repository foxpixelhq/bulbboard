// Whether a request that names a session comes from inside it (src/sessionProof.ts): the cases of one
// request, the time limit, what is kept per connection, one look at a time, and what each proof grants.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ActionContext, helpers } from '../src/actions/context.ts';
import type { Lookup, PeerAnswer, TreeAnswer, TreeLookup } from '../src/platform/peerProcess.ts';
import type { Caller } from '../src/server.ts';
import { TIMING } from '../src/timing.ts';
import { type Origin, PROOF_KEPT_MS, type Proof, type ProofDeps, REFUSAL_KEPT_MS, SESSIONS_FRESH_MS, SessionProof } from '../src/sessionProof.ts';

type Listed = ReturnType<ProofDeps['sessions']>;
const SESSIONS: Listed = [
  { sessionId: 'orch', pid: 100, live: true, startedAt: 5_000 },
  { sessionId: 'worker', pid: 200, live: true, startedAt: 6_000 },
  { sessionId: 'stopped', pid: null, live: false, startedAt: 7_000 },
  { sessionId: 'init', pid: 1, live: true, startedAt: 8_000 },
  { sessionId: 'dead', pid: 300, live: false, startedAt: 9_000 },
  { sessionId: 'no-start', pid: 400, live: true, startedAt: null },
];
let port = 52000;
const socket = () => ({ remoteAddress: '127.0.0.1', remotePort: ++port, localPort: 4747 });

/** A SessionProof whose lookUp answers each request with `answer(request)` and records every call. */
function proofWith(answer: (request: Lookup) => Promise<PeerAnswer> | PeerAnswer, sessions: () => Listed = () => SESSIONS, limitMs?: number) {
  const looks: Lookup[][] = [];
  const logged: string[] = [];
  const proof = new SessionProof({
    sessions,
    lookUp: async (requests) => (looks.push(requests), Promise.all(requests.map(async (r) => answer(r)))),
    limitMs,
    log: (line) => logged.push(line),
  });
  return { proof, looks, logged };
}
const chain = (...pids: number[]) => (): PeerAnswer => ({ chain: pids });

describe('SessionProof', () => {
  it('proves a session only when its claude process sent the request or is a parent of the sender', async () => {
    const rows: Array<[string, string, (r: Lookup) => Promise<PeerAnswer> | PeerAnswer, Proof, number]> = [
      ['the CLI under the orchestrator', 'orch', chain(102, 101, 100, 1), 'proved', 1],
      ['the claude process itself', 'orch', chain(100, 1), 'proved', 1],
      ['a worker that names the orchestrator: its sender is not under it', 'orch', () => ({ chain: null, why: 'the sender does not run under the session' }), 'refused', 1],
      ['a pid reused by a younger process', 'orch', () => ({ chain: null, why: 'process 100 started after the session did' }), 'refused', 1],
      ['a chain that does not hold the session (a lookup that answers wrong)', 'orch', chain(202, 200, 1), 'refused', 1],
      ['the lookup throws: not sure, ask again', 'orch', () => Promise.reject(new Error('lsof exploded')), 'unsure', 1],
      ['ps or lsof did not finish: not sure, ask again', 'orch', () => ({ chain: null, why: 'lsof did not finish in time', unsure: true }), 'unsure', 1],
      ['a session the list does not name', 'someone', chain(100), 'unlisted', 0],
      ['a session without a process', 'stopped', chain(100), 'refused', 0],
      ['a session whose process is pid 1', 'init', chain(1), 'refused', 0],
      ['a session that is not live', 'dead', chain(300), 'refused', 0],
      ['a session whose start is not known', 'no-start', chain(400), 'refused', 0],
    ];
    for (const [what, claimed, answer, want, lookups] of rows) {
      const { proof, looks, logged } = proofWith(answer);
      const got = await proof.prove(claimed, socket());
      assert.equal(got.proof, want, what);
      assert.equal(got.why === null, want === 'proved' || want === 'unlisted', `${what}: a reason for anything but a proof`);
      assert.equal(looks.length, lookups, `${what}: lookups`);
      assert.equal(logged.length, want === 'refused' || want === 'unsure' ? 1 : 0, `${what}: a refusal is logged`);
    }
    // What the lookup is asked: the session's process, its start, and every other live session's process.
    const { proof, looks } = proofWith(chain(100));
    const conn = socket();
    await proof.prove('orch', conn);
    assert.deepEqual(looks[0], [{ conn: { peerPort: conn.remotePort, serverPort: 4747 }, root: 100, startedAt: 5_000, others: [200, 1, 400] }]);
  });

  it('counts nothing before the session list is read, and nothing that is not a loopback connection', async () => {
    assert.equal((await proofWith(chain(100), () => null).proof.prove('orch', socket())).proof, 'unlisted');
    for (const odd of [{ ...socket(), remoteAddress: '10.0.0.2' }, { ...socket(), remoteAddress: '::1' }, { ...socket(), remotePort: undefined }, { remoteAddress: '127.0.0.1' }]) {
      const { proof, looks } = proofWith(chain(100));
      assert.equal((await proof.prove('orch', odd)).proof, 'refused', JSON.stringify(odd));
      assert.equal(looks.length, 0);
    }
  });

  it('gives up at its time limit, its wait for a turn included, and counts the request as no session\'s for now', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { proof, logged } = proofWith(() => new Promise<PeerAnswer>(() => {}), () => SESSIONS, 2_000);
    const first = proof.prove('orch', socket());
    t.mock.timers.tick(500);
    // This one waits for the first look, which never ends: its own limit still holds.
    const second = proof.prove('worker', socket());
    t.mock.timers.tick(1_499);
    let settled = false;
    void first.then(() => (settled = true));
    await Promise.resolve();
    assert.equal(settled, false, 'still waiting just before the limit');
    t.mock.timers.tick(1);
    assert.deepEqual(await first, { proof: 'unsure', why: 'the check did not finish in time' });
    t.mock.timers.tick(500);
    assert.equal((await second).proof, 'unsure');
    assert.match(logged[0]!, /for now: the check did not finish in time/);
  });

  it('keeps a proof for the connection and session for a minute, a refusal for a moment, and asks again for another session', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const unsure: PeerAnswer = { chain: null, why: 'lsof did not finish in time', unsure: true };
    const refused: PeerAnswer = { chain: null, why: 'the sender does not run under the session' };
    const answers: PeerAnswer[] = [unsure, { chain: [102, 101, 100, 1] }, refused, refused, { chain: [102, 101, 100, 1] }, refused];
    let listed = SESSIONS;
    const { proof, looks } = proofWith(() => answers.shift() ?? { chain: null, why: 'asked too often' }, () => listed);
    const conn = socket();
    assert.equal((await proof.prove('orch', conn)).proof, 'unsure', 'the first lookup did not finish');
    assert.equal((await proof.prove('orch', conn)).proof, 'unsure', 'kept for a moment: the connection does not make it look again');
    assert.equal(looks.length, 1);
    t.mock.timers.tick(REFUSAL_KEPT_MS);
    assert.equal((await proof.prove('orch', conn)).proof, 'proved', 'asked again once the moment passed');
    t.mock.timers.tick(PROOF_KEPT_MS - 1);
    assert.equal((await proof.prove('orch', conn)).proof, 'proved', 'a proof is kept for a minute');
    assert.equal(looks.length, 2);
    assert.equal((await proof.prove('worker', conn)).proof, 'refused', 'another session on the same connection is looked up on its own');
    assert.equal((await proof.prove('worker', conn)).proof, 'refused');
    assert.equal(looks.length, 3);
    assert.equal((await proof.prove('orch', socket())).proof, 'refused', 'another connection is looked up anew');
    assert.equal(looks.length, 4);
    // The orchestrator's session ended and a new one is listed with its pid: the kept proof was for the old one.
    listed = SESSIONS!.map((s) => (s.sessionId === 'orch' ? { ...s, startedAt: s.startedAt! + 60_000 } : s));
    assert.equal((await proof.prove('orch', conn)).proof, 'proved', 'looked up again for the session as listed now');
    assert.equal(looks.length, 5);
    listed = SESSIONS;
    t.mock.timers.tick(1);
    assert.equal((await proof.prove('orch', conn)).proof, 'refused', 'the minute is over: looked up again');
    assert.equal(looks.length, 6);
  });

  it('runs one look at a time, and the next one takes every request that waited for it', async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    let running = 0;
    let most = 0;
    const looks: number[] = [];
    const proof = new SessionProof({
      sessions: () => SESSIONS,
      lookUp: async (requests) => {
        running++;
        most = Math.max(most, running);
        looks.push(requests.length);
        await gate;
        running--;
        return requests.map((r) => (r.root === 100 ? { chain: [101, 100, 1] } : { chain: null, why: 'the sender does not run under the session' }));
      },
    });
    const first = proof.prove('orch', socket());
    // Fifty forged requests and the orchestrator's own while the first look runs.
    const forged = Array.from({ length: 50 }, () => proof.prove('worker', socket()));
    const own = proof.prove('orch', socket());
    await Promise.resolve();
    release();
    assert.equal((await first).proof, 'proved');
    assert.deepEqual((await Promise.all(forged)).map((a) => a.proof), Array(50).fill('refused'));
    assert.equal((await own).proof, 'proved');
    assert.deepEqual([most, looks], [1, [1, 51]], 'one look at a time; the second took all 51 that waited');
  });

  it('writes at most one log line a second and says how many it left out', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const { proof, logged } = proofWith(() => ({ chain: null, why: 'the sender does not run under the session' }));
    for (let i = 0; i < 5; i++) await proof.prove('orch', socket());
    t.mock.timers.tick(1_000);
    await proof.prove('orch', socket());
    assert.equal(logged.length, 2);
    assert.match(logged[1]!, /\(and 4 more since the last line\)$/);
  });
});

describe('SessionProof.fromSession, for the person-only routes', () => {
  /** A SessionProof whose lookUpTrees answers with `answer(request)` and records every request it is asked. */
  function treesWith(answer: (r: TreeLookup) => Promise<TreeAnswer> | TreeAnswer, sessions: () => Listed = () => SESSIONS, extra: Partial<ProofDeps> = {}) {
    const asked: TreeLookup[] = [];
    const proof = new SessionProof({ sessions, lookUp: async () => [], lookUpTrees: async (rs) => Promise.all(rs.map(async (r) => (asked.push(r), answer(r)))), ...extra });
    return { proof, asked };
  }

  it('counts a sender under any live session as that session\'s, whatever it names, and anything it cannot tell as unsure', async () => {
    const rows: Array<[string, ReturnType<typeof treesWith>, Origin, number]> = [
      ['under the worker', treesWith(() => ({ sender: 202, under: 200, name: 'curl' })), { from: 'session', sender: 202, sessionId: 'worker', name: 'curl' }, 1],
      ['under none of them: the page, a plain terminal', treesWith(() => ({ sender: 77, under: null })), { from: 'outside', sender: 77 }, 1],
      ['no sender found', treesWith(() => ({ why: 'the sender was not found', unsure: true })), { from: 'unsure', why: 'the sender was not found' }, 1],
      ['the look throws', treesWith(() => Promise.reject(new Error('lsof exploded'))), { from: 'unsure', why: 'the check did not finish' }, 1],
      ['the look outlasts its limit', treesWith(() => new Promise<TreeAnswer>(() => {}), undefined, { personLimitMs: 20 }), { from: 'unsure', why: 'the check did not finish' }, 1],
      ['no live session with a process: the names of its parents still looked at', treesWith((r) => ({ sender: 77, under: r.sessions.length === 0 && r.byName ? null : 1 }), () => SESSIONS!.filter((s) => !s.live || s.pid === 1)), { from: 'outside', sender: 77 }, 1],
      // No list: the page does not wait, the sender's parents decide by name (a claude process among them).
      ['no list, a claude process among the parents', treesWith((r) => (r.byName ? { sender: 202, under: 150 } : { sender: 202, under: null }), () => null), { from: 'session', sender: 202, sessionId: null, name: null }, 1],
      ['no list, none among the parents: the browser, a plain terminal', treesWith(() => ({ sender: 77, under: null }), () => null), { from: 'outside', sender: 77 }, 1],
      ['no list, no sender found', treesWith(() => ({ why: 'the sender was not found', unsure: true }), () => null), { from: 'unsure', why: 'the sender was not found' }, 1],
    ];
    for (const [what, { proof, asked }, want, looks] of rows) {
      assert.deepEqual(await proof.fromSession(socket()), want, what);
      assert.equal(asked.length, looks, `${what}: looks`);
    }
    const none = new SessionProof({ sessions: () => SESSIONS, lookUp: async () => [] });
    assert.deepEqual(await none.fromSession(socket()), { from: 'unsure', why: 'no look is available' }, 'without a look every request is unsure');
    const odd = treesWith(() => ({ sender: 77, under: null }));
    assert.deepEqual(await odd.proof.fromSession({ ...socket(), remoteAddress: '10.0.0.2' }), { from: 'unsure', why: 'not a loopback connection' });
    // What it asks: every live session's process and start, pid 1 left out, the start unknown kept.
    const { proof, asked } = treesWith(() => ({ sender: 77, under: null }));
    const conn = socket();
    await proof.fromSession(conn);
    assert.deepEqual(asked[0], { conn: { peerPort: conn.remotePort, serverPort: 4747 }, sessions: [{ root: 100, startedAt: 5_000 }, { root: 200, startedAt: 6_000 }, { root: 400, startedAt: null }], byName: true });
    // Before the first reading it reads the list once, and goes on with it.
    let list: Listed = null;
    const first = treesWith(() => ({ sender: 202, under: 200 }), () => list, { readSessions: async () => void (list = SESSIONS) });
    assert.equal((await first.proof.fromSession(socket())).from, 'session');
    // Age counts from the start of the read the list came from. While the poll runs (every TIMING.poll.sessionsMs)
    // the page's actions start no read; an older list is read again first, and one whose read fails is still used,
    // the parents' names (always looked at) catching a session started since.
    const rowsAged: Array<[string, number, boolean, number]> = [
      ['a poll round and a read old', TIMING.poll.sessionsMs + 1_000, false, 0],
      ['older than SESSIONS_FRESH_MS', SESSIONS_FRESH_MS + 1, true, 1],
      ['older, and its read fails', SESSIONS_FRESH_MS + 1, false, 1],
    ];
    for (const [what, age, reads, want] of rowsAged) {
      let read = 0;
      let readAt = Date.now() - age;
      const aged = treesWith(() => ({ sender: 77, under: null }), () => SESSIONS, {
        readSessions: async () => void (read++, reads && (readAt = Date.now())),
        sessionsReadAt: () => readAt,
      });
      const conn = socket();
      assert.equal((await aged.proof.fromSession(conn)).from, 'outside', what);
      assert.equal(read, want, `${what}: readings`);
      assert.deepEqual([aged.asked[0]?.byName, aged.asked[0]?.sessions.length], [true, 3], `${what}: by name too, beside the list`);
      // The answer kept for the connection comes first: asked again, it reads nothing, however old the list is.
      readAt = Date.now() - SESSIONS_FRESH_MS * 2;
      assert.equal((await aged.proof.fromSession(conn)).from, 'outside', `${what}: again`);
      assert.deepEqual([read, aged.asked.length], [want, 1], `${what}: the kept answer, no read and no look`);
    }
  });

  it('keeps a session\'s answer for the connection, an outside one for a minute while the list stays, an unsure one for a moment', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    let list: Listed = SESSIONS;
    let answer: TreeAnswer = { sender: 202, under: 200 };
    const { proof, asked } = treesWith(() => answer, () => list);
    const inside = socket();
    await proof.fromSession(inside);
    answer = { sender: 202, under: null };
    list = SESSIONS!.filter((s) => s.sessionId !== 'orch');
    t.mock.timers.tick(PROOF_KEPT_MS * 10);
    assert.equal((await proof.fromSession(inside)).from, 'session', 'from inside a session for as long as the connection lasts');
    assert.equal(asked.length, 1);

    const outside = socket();
    await proof.fromSession(outside);
    t.mock.timers.tick(PROOF_KEPT_MS - 1);
    await proof.fromSession(outside);
    assert.equal(asked.length, 2, 'kept while the list is the same');
    list = SESSIONS;
    await proof.fromSession(outside);
    assert.equal(asked.length, 3, 'a session started or ended: asked again');
    t.mock.timers.tick(PROOF_KEPT_MS);
    await proof.fromSession(outside);
    assert.equal(asked.length, 4, 'and after a minute');

    answer = { why: 'lsof did not finish in time', unsure: true };
    const busy = socket();
    await proof.fromSession(busy);
    await proof.fromSession(busy);
    assert.equal(asked.length, 5, 'unsure is kept for a moment');
    t.mock.timers.tick(REFUSAL_KEPT_MS);
    await proof.fromSession(busy);
    assert.equal(asked.length, 6);
  });
});

describe('what each proof grants (src/actions/context.ts)', () => {
  const orchestrator = { sessionId: 'orch', name: 'bulbboard-orchestrator', live: true };
  const ctxWith = (sessions: unknown[] | null) =>
    ({ sessions: () => sessions, isOrchestrator: (s: { sessionId: string }) => s.sessionId === 'orch', settings: { operator: () => 'Ada' } }) as unknown as ActionContext;
  const named = (id: string, proof: Proof, why: string | null = null): Caller => ({ fromPage: false, sessionId: proof === 'proved' ? id : null, claim: { id, proof, why } });

  it('gives a session\'s rights only to a proved session; one not listed yet or not checked yet is told to ask again', () => {
    const { taskAuthor, callerName } = helpers(ctxWith([orchestrator, { sessionId: 'worker', name: 'w1', live: true }]));
    const rows: Array<[string, Caller, ReturnType<typeof taskAuthor>, string]> = [
      ['the orchestrator, proved', named('orch', 'proved'), { kind: 'orchestrator' }, 'the orchestrator'],
      ['a worker, proved', named('worker', 'proved'), { kind: 'session', sessionId: 'worker', name: 'w1' }, 'w1'],
      ['the orchestrator id from another process', named('orch', 'refused'), { kind: 'cli' }, 'a session'],
      ['the orchestrator id, the check did not finish', named('orch', 'unsure'), null, 'a session'],
      ['an id the list does not name yet', named('fresh', 'unlisted'), null, 'a session'],
      ['no session named', { fromPage: false, sessionId: null, claim: null }, { kind: 'cli' }, 'a session'],
      ['the page', { fromPage: true, sessionId: null, claim: null }, { kind: 'page' }, 'a session'],
    ];
    for (const [what, caller, author, name] of rows) {
      assert.deepEqual(taskAuthor(caller), author, `${what}: author`);
      assert.equal(callerName(caller), name, `${what}: name`);
    }
  });

  it('tells a caller it cannot tell yet why, in words the anchor hook asks again on', () => {
    const rows: Array<[string, unknown[] | null, Caller, RegExp]> = [
      ['the check did not finish: its cause', [orchestrator], named('orch', 'unsure', 'lsof did not finish in time'), /^Bulbboard did not finish checking that this call comes from the session it names \(lsof did not finish in time\)\. Try again in a moment\.$/],
      ['a session the list does not name yet', [orchestrator], named('fresh', 'unlisted'), /^Bulbboard does not know this session yet\. Try again in a moment\.$/],
      ['the list was not read yet', null, named('fresh', 'unlisted'), /^Bulbboard has not read the sessions yet, so it cannot tell who asks\. Try again in a moment\.$/],
    ];
    // The pattern bin/bulbboard.mjs's anchor hook asks again on.
    const hookRetries = /not (?:read the sessions|know this session) yet|did not finish checking/;
    for (const [what, sessions, caller, message] of rows) {
      const answer = helpers(ctxWith(sessions)).notYet(caller);
      assert.equal(answer.status, 409, what);
      const text = (answer.body as { message: string }).message;
      assert.match(text, message, what);
      assert.match(text, hookRetries, `${what}: the hook asks again`);
    }
  });
});
