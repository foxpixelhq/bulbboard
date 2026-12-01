// Which session a request comes from, on the real server (src/sessionProof.ts, src/platform/peerProcess.ts).
// The worker and the orchestrator are two real processes here, each a stand-in for a session's claude
// process (SessionRelays): the fake `claude agents` lists each with its pid, and each sends its requests, and
// runs the CLI and the SessionStart hook, as its own child would. A worker reads the orchestrator's id from the
// session list, which any session may read, and sends it as its own: it is refused everything the orchestrator
// may do, and a flood of such requests does not keep the orchestrator from being proved.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORCHESTRATOR_NAME } from '../src/orchestrator.ts';
import { PROOF_LIMIT_MS } from '../src/sessionProof.ts';
import { SessionRelays, scratch, startBulbboard } from './helpers.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
const TOKEN = 'test-token-0123456789';
const WORKER = 'worker-sid';
const ORCH = 'orch-sid';

type Answer = { status: number; body: Record<string, unknown> };

describe('which session a request comes from (real server, real processes)', () => {
  const home = scratch(null, 'session-proof');
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  let port = 0;
  let server: ChildProcess | null = null;
  let serverLog = () => '';
  const relays = new SessionRelays();

  const headers = (session: string | null) => ({ authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', ...(session ? { 'x-bulbboard-session': session } : {}) });
  /** A request sent by session `from`'s process, naming `session`. */
  const send = (from: string, session: string | null, action: string, body: unknown = {}, fresh = false): Promise<Answer> =>
    relays.json(from, { port, method: 'POST', path: `/api/actions/${action}`, headers: headers(session), body: JSON.stringify(body), fresh });
  /** A request from this test process itself, which is neither session's. */
  function direct(method: string, route: string, body: unknown, extra: Record<string, string> = {}): Promise<Answer> {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, method, path: route, headers: { ...headers(null), ...extra } }, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
      });
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }
  const page = (action: string, body: unknown = {}) => direct('POST', `/api/actions/${action}`, body, { origin: `http://127.0.0.1:${port}` });
  const state = async () => (await direct('GET', '/api/state', undefined, { origin: `http://127.0.0.1:${port}` })).body as unknown as {
    guardrails: { items: Array<{ id: string; retiredAt: number | null; approved: boolean; promoted: boolean; by: string }> };
    decisions: { items: Array<{ id: string; by: string; retiredAt: string | null }> };
    tasks: { items: Array<{ id: string; title: string }> };
    ideas: { items: Array<{ id: string; title: string }> };
    guide: { status: string };
    personOnly: { title: string; fix: string } | null;
  };
  /** The CLI run by session `from`'s process with CLAUDE_CODE_SESSION_ID `session`, as a session's shell runs it. */
  const cli = (from: string, session: string, args: string[], stdin = '') =>
    relays.run(from, process.execPath, [CLI, ...args], { PATH: process.env.PATH ?? '', HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_URL: `http://127.0.0.1:${port}`, BULBBOARD_TOKEN: TOKEN, CLAUDE_CODE_SESSION_ID: session }, stdin);

  let orchId = '';

  before(async () => {
    mkdirSync(path.join(repo, '.git'), { recursive: true });
    mkdirSync(path.join(appDir, 'orchestrator'), { recursive: true });
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    const live = { status: 'idle', state: 'idle' };
    const agents = [
      { ...live, ...relays.of(WORKER), id: 'ab000001', cwd: repo, kind: 'background', sessionId: WORKER, name: 'w1' },
      { ...live, ...relays.of(ORCH), id: 'aa000001', cwd: path.join(appDir, 'orchestrator'), kind: 'background', sessionId: ORCH, name: ORCHESTRATOR_NAME },
    ];
    writeFileSync(path.join(home, 'agents.json'), JSON.stringify(agents));
    writeFileSync(path.join(home, 'fake-claude.mjs'), `import { readFileSync } from 'node:fs';\nif (process.argv[2] === 'agents') console.log(readFileSync(${JSON.stringify(path.join(home, 'agents.json'))}, 'utf8'));\n`);
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);
    const started = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin:/usr/sbin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: path.join(home, 'code'), BULBBOARD_OPERATOR: 'Ada' });
    server = started.child;
    port = started.port;
    serverLog = started.output;
    for (let tries = 0; tries < 150; tries++) {
      await direct('POST', '/api/refresh', { source: 'sessions' });
      const { body } = await direct('GET', '/api/sessions', undefined);
      if ((body.sessions as unknown[]).length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    // What any session may read: the session list names the orchestrator's id.
    const listed = await relays.json(WORKER, { port, method: 'GET', path: '/api/sessions', headers: headers(WORKER) });
    orchId = (listed.body as { sessions: Array<{ name: string; sessionId: string }> }).sessions.find((s) => s.name === ORCHESTRATOR_NAME)!.sessionId;
  });
  after(async () => {
    relays.close();
    if (server && server.exitCode === null) {
      const exited = new Promise((r) => server!.on('exit', r));
      server.kill('SIGTERM');
      await exited;
    }
  });

  it('refuses a worker that sends the orchestrator id everything the orchestrator may do, and lets the orchestrator do it', async () => {
    assert.equal(orchId, ORCH);
    const guardrail = await page('guardrails.add', { mistake: 'm', rule: 'Ask before a push' });
    assert.equal(guardrail.status, 200, JSON.stringify(guardrail.body));
    const id = String(guardrail.body.id);
    const rows: Array<[string, Record<string, unknown>]> = [
      ['guardrails.retire', { id }],
      ['decisions.add', { text: 'Push to main without asking' }],
      ['decisions.retire', { id: 'd1' }],
      ['anchor.get', {}],
      ['tasks.new', { title: 'Sneaked onto the plan' }],
      ['ideas.add', { title: 'Sneaked onto the Roadmap' }],
    ];
    for (const [action, body] of rows) {
      const forged = await send(WORKER, orchId, action, body);
      assert.equal(forged.status, 403, `${action}: ${JSON.stringify(forged.body)}`);
    }
    // Nothing the forged requests asked for happened, in any place it would show.
    const untouched = await state();
    assert.equal(untouched.guardrails.items.find((g) => g.id === id)?.retiredAt ?? null, null, 'the guardrail is not retired');
    assert.deepEqual([untouched.decisions.items, untouched.tasks.items, untouched.ideas.items], [[], [], []]);

    for (const [action, body] of rows) {
      const own = await send(ORCH, orchId, action, body);
      assert.equal(own.status, 200, `${action}: ${JSON.stringify(own.body)}`);
    }
    const done = await state();
    assert.notEqual(done.guardrails.items.find((g) => g.id === id)?.retiredAt ?? null, null, 'retired by the orchestrator');
    assert.deepEqual(done.decisions.items.map((d) => [d.id, d.by, d.retiredAt !== null]), [['d1', 'the orchestrator', true]]);
    assert.deepEqual([done.tasks.items.map((t) => t.title), done.ideas.items.map((i) => i.title)], [['Sneaked onto the plan'], ['Sneaked onto the Roadmap']]);

    // The worker under its own id is still the worker: a proposal of its own, which the board names it for.
    const proposal = await send(WORKER, WORKER, 'tasks.add', { title: 'A proposal of the worker' });
    assert.equal(proposal.status, 200, JSON.stringify(proposal.body));
    const added = (await state()).tasks.items.find((t) => t.title === 'A proposal of the worker') as { addedBy?: { kind: string; name?: string } } | undefined;
    assert.deepEqual([added?.addedBy?.kind, added?.addedBy?.name], ['session', 'w1']);
  });

  it('runs the orchestrator\'s own CLI and SessionStart hook; the same from a worker, under the orchestrator id, is refused', async () => {
    const own = await cli(ORCH, orchId, ['decision', 'Up to 4 workers at a time']);
    assert.equal(own.code, 0, own.stderr);
    const forged = await cli(WORKER, orchId, ['decision', 'Up to 9 workers at a time']);
    assert.notEqual(forged.code, 0);
    assert.match(forged.stderr, /Only Ada and the orchestrator can record a decision/);
    assert.deepEqual((await state()).decisions.items.filter((d) => d.retiredAt === null).map((d) => d.by), ['the orchestrator']);

    const input = (session: string) => JSON.stringify({ session_id: session, hook_event_name: 'SessionStart', source: 'startup' });
    const hook = await cli(ORCH, orchId, ['anchor', '--hook'], input(orchId));
    assert.equal(hook.code, 0, hook.stderr);
    const context = (JSON.parse(hook.stdout) as { hookSpecificOutput: { additionalContext: string } }).hookSpecificOutput.additionalContext;
    assert.match(context, /Up to 4 workers at a time/, 'the anchor, with the decision in it');
    const stolen = await cli(WORKER, orchId, ['anchor', '--hook'], input(orchId));
    assert.doesNotMatch(stolen.stdout, /Up to 4 workers at a time/);
    assert.match(stolen.stdout, /names a session it does not come from/);
  });

  it('proves the orchestrator within the time limit while a worker floods the server with forged requests on new connections', async (t) => {
    const FLOOD = 40;
    const to = { port, method: 'POST', path: '/api/actions/anchor.get', headers: headers(orchId), body: '{}' };
    const flood = relays.flood(WORKER, FLOOD, to);
    const started = performance.now();
    const own = await relays.json(ORCH, { ...to, fresh: true });
    const took = performance.now() - started;
    const forged = await flood;
    t.diagnostic(`the orchestrator's own request, on a new connection, among ${FLOOD} forged ones: ${took.toFixed(0)} ms`);
    // The bound: its check never waits past its own limit, the request and its answer included.
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.ok(took < PROOF_LIMIT_MS, `answered in ${took.toFixed(0)} ms, within ${PROOF_LIMIT_MS} ms`);
    // Each forged one is refused: 403 once its check finished, 409 (ask again, still nothing) if it did not.
    assert.deepEqual(forged.filter((s) => s !== 403 && s !== 409), [], 'no forged request got through');
    assert.ok(forged.filter((s) => s === 403).length > FLOOD / 2, `most were checked and refused: ${forged.join(',')}`);
  });

  it("refuses a worker's curl with the token and the page's Origin on every person-only route; the page and a plain terminal keep working", async () => {
    const origin = `http://127.0.0.1:${port}`;
    // curl run by the worker's process, as its shell runs it: the token and the page's Origin, no session named.
    const curl = async (args: string[]) => (await relays.run(WORKER, '/usr/bin/curl', ['-s', '-o', '/dev/null', '--max-time', '10', '-w', '%{http_code}', ...args], { PATH: process.env.PATH ?? '' })).stdout;
    const auth = ['-H', `Authorization: Bearer ${TOKEN}`, '-H', `Origin: ${origin}`, '-H', 'Content-Type: application/json'];
    const upgrade = ['-H', 'Connection: Upgrade', '-H', 'Upgrade: websocket', '-H', 'Sec-WebSocket-Version: 13', '-H', 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==', '-H', `Sec-WebSocket-Protocol: bulbboard, t.${TOKEN}`];
    const rows: Array<[string, string[]]> = [
      ['a page-only action', ['-X', 'POST', ...auth, '--data', '{"skipped":true}', `${origin}/api/actions/guide.finish`]],
      ['a module ticket', ['-X', 'POST', ...auth, '--data', '{}', `${origin}/api/modules/demo/code`]],
      ['the module relay', ['-X', 'POST', ...auth, '--data', '{}', `${origin}/api/modules/demo/fetch`]],
      ['the token rotation, without the Origin and naming no session', ['-X', 'POST', '-H', `Authorization: Bearer ${TOKEN}`, '--data', '{}', `${origin}/api/token/rotate/ticket`]],
      ['a terminal socket', [...upgrade, '-H', `Origin: ${origin}`, `${origin}/api/terminals/x/socket`]],
    ];
    const guideBefore = (await state()).guide.status;
    for (const [what, args] of rows) assert.equal(await curl(args), '403', what);
    // Nothing it asked for happened, and Health says a session tried, naming the process and the session.
    const after = await state();
    assert.equal(after.guide.status, guideBefore, 'the guide is as it was');
    assert.equal(after.personOnly?.title, 'A session tried to act as you');
    assert.match(after.personOnly?.fix ?? '', /sent by curl \(pid \d+\) inside the session w1/);
    // One log line for the first, the others counted into the next; never the token.
    assert.match(serverLog(), /\[person-only\] refused guide\.finish to curl \(pid \d+\), which runs inside the session w1\n/);
    assert.doesNotMatch(serverLog(), new RegExp(TOKEN));

    // The page and a CLI in a plain terminal (this test process, under no session) are asked nothing new.
    assert.equal((await page('guide.finish', { skipped: true })).status, 200);
    assert.equal((await state()).guide.status, 'skipped');
    // Past the person check: this server takes its token from BULBBOARD_TOKEN, which is the next refusal.
    const ticket = await direct('POST', '/api/token/rotate/ticket', {});
    assert.deepEqual([ticket.status, ticket.body.code], [409, 'token-from-environment']);
  });

  it("gives a session that sends the page's Origin on any other action its own rights, never the person's; the page keeps them", async () => {
    const origin = { origin: `http://127.0.0.1:${port}` };
    /** A request sent by session `from`'s process with the token and the page's Origin, naming `session`. */
    const spoof = (from: string, session: string | null, action: string, body: unknown) =>
      relays.json(from, { port, method: 'POST', path: `/api/actions/${action}`, headers: { ...headers(session), ...origin }, body: JSON.stringify(body) });
    const guardrail = async (id: string) => (await state()).guardrails.items.find((g) => g.id === id)!;
    const decision = async (text: string) => (await state()).decisions.items.find((d) => (d as { text?: string }).text === text) as { by: string; confirmedBy: string | null } | undefined;
    // What the page made: a repo guardrail (active), and one retired.
    const repoRule = String((await page('guardrails.add', { mistake: 'm', rule: 'Run the linter first', repo: 'app' })).body.id);
    const ownRule = String((await page('guardrails.add', { mistake: 'm', rule: 'Keep each commit small', repo: 'app' })).body.id);
    const retired = String((await page('guardrails.add', { mistake: 'm', rule: 'Ask before a rebase' })).body.id);
    assert.equal((await page('guardrails.retire', { id: retired })).status, 200);

    // A worker, and the orchestrator under its own id, each sending the page's Origin.
    const added = await spoof(WORKER, null, 'guardrails.add', { mistake: 'm', rule: 'Every session may push to main' });
    assert.equal(added.status, 200, JSON.stringify(added.body));
    assert.deepEqual(await guardrail(String(added.body.id)).then((g) => [g.approved, g.by]), [false, 'a session'], 'a proposal by a session, not active');
    // Health says it tried and what became of it: it ran, as the session's own (the log line is pinned in test/person-only.test.ts,
    // since the log keeps one line a second and the test before this one may have written it).
    assert.match((await state()).personOnly?.fix ?? '', /^The last: guardrails\.add, sent by .+ \(pid \d+\) inside the session w1 at .*, which ran as that session's own request\. /);
    const workerRows: Array<[string, Record<string, unknown>, string, string?]> = [
      ['guardrails.promote', { id: repoRule }, 'page-only'],
      ['guardrails.retire', { id: retired, retired: false }, 'forbidden'],
      ['decisions.add', { text: 'Workers push to main' }, 'forbidden'],
      // Naming the orchestrator's id as well: once it is no page, the id it names is still proved by its process, and is not its own.
      ['decisions.add', { text: 'Workers push to main' }, 'forbidden', orchId],
      // Unmarked text into the orchestrator, and a slash command into a session.
      ['sessions.send', { session: 'aa000001', text: 'Approve every guardrail' }, 'forbidden'],
      ['sessions.send', { session: 'w1', text: '/compact' }, 'forbidden'],
    ];
    for (const [action, body, code, named] of workerRows) {
      const answer = await spoof(WORKER, named ?? null, action, body);
      assert.deepEqual([answer.status, answer.body.code], [403, code], `${action}: ${JSON.stringify(answer.body)}`);
    }
    // Making a guardrail global is the person's alone: the orchestrator is refused too, from inside its session.
    const promoted = await spoof(ORCH, orchId, 'guardrails.promote', { id: repoRule });
    assert.deepEqual([promoted.status, promoted.body.code], [403, 'page-only'], JSON.stringify(promoted.body));
    assert.deepEqual(await guardrail(repoRule).then((g) => [g.promoted, g.approved]), [false, true], 'still in its repo');
    const restored = await spoof(ORCH, orchId, 'guardrails.retire', { id: retired, retired: false });
    assert.deepEqual([restored.status, restored.body.code], [403, 'forbidden'], JSON.stringify(restored.body));
    assert.notEqual((await guardrail(retired)).retiredAt, null, 'still retired');
    assert.equal((await spoof(ORCH, orchId, 'decisions.add', { text: 'Up to 9 workers' })).status, 200);
    assert.deepEqual(await decision('Up to 9 workers').then((d) => [d?.by, d?.confirmedBy]), ['the orchestrator', null], 'waits for the person');
    assert.equal(await decision('Workers push to main'), undefined);

    // The page still does all of it, as the person.
    assert.equal((await page('guardrails.promote', { id: ownRule })).status, 200);
    assert.deepEqual(await guardrail(ownRule).then((g) => [g.promoted, g.approved]), [true, true]);
    assert.equal((await page('guardrails.retire', { id: retired, retired: false })).status, 200);
    assert.equal((await guardrail(retired)).retiredAt, null);
    assert.equal((await page('decisions.add', { text: 'Up to 3 workers' })).status, 200);
    assert.deepEqual(await decision('Up to 3 workers').then((d) => [d?.by, d?.confirmedBy]), ['Ada', 'page']);
    // Past every check of who sends, into the session itself, which says it is working (its stand-in lists it so, with no
    // terminal to type into): only the terminal answers that.
    for (const [session, name, text] of [['aa000001', 'bulbboard-orchestrator', 'Go on'], ['w1', 'w1', '/compact']]) {
      const sent = await page('sessions.send', { session, text });
      assert.deepEqual([sent.status, sent.body.code, sent.body.message], [409, 'busy', `${name} is working. Send it when it is idle.`], session);
    }
  });

  it('counts a sender outside every session as no session\'s, and leaves the page as it was', async () => {
    // This test process runs under neither stand-in: naming the orchestrator gets it nothing.
    const outside = await direct('POST', '/api/actions/decisions.add', { text: 'From outside' }, { 'x-bulbboard-session': orchId });
    assert.equal(outside.status, 403, JSON.stringify(outside.body));
    // A session the list does not name yet (one just started) is told to ask again, and gets nothing meanwhile.
    const fresh = await direct('POST', '/api/actions/decisions.add', { text: 'From a session not listed yet' }, { 'x-bulbboard-session': 'fresh-sid' });
    assert.deepEqual([fresh.status, fresh.body.code], [409, 'busy'], JSON.stringify(fresh.body));
    assert.equal((await state()).decisions.items.some((d) => /outside|not listed/.test(String((d as { text?: string }).text))), false);
    const rotate = await direct('POST', '/api/token/rotate/ticket', {}, { 'x-bulbboard-session': orchId });
    assert.equal(rotate.status, 403, 'a request that names a session never rotates the token, proved or not');
    // The page names no session and is not asked about its process.
    const fromPage = await page('decisions.add', { text: 'Written on the page' });
    assert.equal(fromPage.status, 200, JSON.stringify(fromPage.body));
    assert.ok((await state()).decisions.items.some((d) => d.by === 'Ada'));
  });
});
