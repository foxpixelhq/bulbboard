// The CLI tests: wait: restarts, questions, prompts, the plan limit, API errors.
// bin/bulbboard.mjs runs as a real process against the fake server of test/cli-fake.ts. The cli*.test.ts files
// run side by side, each against a fake server of its own; none depends on another.
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:http';
import { type AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { readJob } from '../src/macAccess.ts';
import { parseAgents } from '../src/parsers/agents.ts';
import { apiSession, jobFileMatters, sessionView } from '../src/state.ts';
import { NO_READING } from '../src/transcripts.ts';
import { type FakeSession, NOTHING_LISTENS, accepting, cli, fake, posted, readFixture, resetFake, session, startFake, stopFake } from './cli-fake.ts';

const CLI = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));

before(startFake);
after(stopFake);

describe('bulbboard CLI', () => {
  // One fake server for every test of this file: resetFake puts back what a test set, so none depends on
  // another's order or leftovers, and a failed test does not leave its state behind.
  beforeEach(resetFake);

  it('waits through a session list the server has not read yet, instead of calling the names unknown', async () => {
    fake.unreadRounds = 2;
    fake.script = [[session({ activity: 'idle' })]];
    const waited = await cli(['wait', 'worker']);
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), 'worker: idle');

    fake.unreadRounds = 1_000;
    const timeout = await cli(['wait', 'worker', '--timeout', '1'], { BULBBOARD_POLL_SECONDS: '0.2' });
    assert.equal(timeout.code, 1);
    assert.match(timeout.stderr, /^Bulbboard has not read the session list yet after 1 s\. Try again in a moment\.$/m);
  });

  // A restart takes Bulbboard off its port for a few seconds; a wait polling then ended with exit 1.
  it('rides out a restart: a wait keeps going while Bulbboard does not answer for a moment', async () => {
    const probe = createServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', r));
    const port = (probe.address() as AddressInfo).port;
    await new Promise((r) => probe.close(r));
    const back = createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ sessions: [session({ activity: 'idle' })], listed: true }));
    });
    const comesBack = setTimeout(() => back.listen(port, '127.0.0.1'), 800);
    try {
      const waited = await cli(['wait', 'worker'], { BULBBOARD_URL: `http://127.0.0.1:${port}`, BULBBOARD_POLL_SECONDS: '0.2' });
      assert.equal(waited.code, 0, waited.stderr);
      assert.equal(waited.stdout.trim(), 'worker: idle');
    } finally {
      clearTimeout(comesBack);
      back.close();
      back.closeAllConnections();
    }

    // One that does not come back ends the wait once the restart time is over.
    const gone = await cli(['wait', 'worker'], { BULBBOARD_URL: `http://127.0.0.1:${NOTHING_LISTENS}`, BULBBOARD_POLL_SECONDS: '0.2', BULBBOARD_RESTART_SECONDS: '0.5' });
    assert.equal(gone.code, 1);
    assert.equal(gone.stderr.trim(), `Bulbboard is not answering at http://127.0.0.1:${NOTHING_LISTENS}. Is it running?`);
  });

  it('send --wait waits for the first read of the session list before it checks the names', async () => {
    fake.unreadRounds = 2;
    accepting.add('worker');
    fake.script = [[session({ activity: 'idle' })]];
    const sent = await cli(['send', 'worker', '--wait', '--', 'go']);
    assert.equal(sent.code, 0, sent.stderr);
    assert.equal(sent.stdout.trim(), 'worker: sent\nworker: idle');
  });

  it('exits 3 for a session that asked a question in its reply, and says send can answer it', async () => {
    fake.script = [[session({ activity: 'waiting', asked: true }), session({ name: 'dialog', id: 'eeee5555', activity: 'waiting' })]];
    const both = await cli(['wait', 'worker', 'dialog']);
    assert.equal(both.code, 3);
    assert.match(both.stderr, /^Waiting on the user \(a permission prompt or a dialog\): dialog$/m);
    assert.match(both.stderr, /^worker asked a question in its reply; answer it with: bulbboard send worker -- <text>$/m);

    fake.script = [[session({ activity: 'waiting', asked: true })]];
    const alone = await cli(['wait', 'worker']);
    assert.equal(alone.code, 3);
    assert.doesNotMatch(alone.stderr, /permission prompt/, 'no dialog is open');

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^worker\s+aaaa1111\s+asked you a question\s+background\s+app/m);

    // A task's worker that waits on the orchestrator (askedTo, src/workerAsks.ts): wait and sessions say so, and not that
    // it asked the user, so the orchestrator's watchers do not report it as the user's question.
    fake.script = [[session({ activity: 'waiting', asked: true, askedTo: 'orchestrator' }), session({ name: 'dialog', id: 'eeee5555', activity: 'waiting' })]];
    const routed = await cli(['wait', 'worker', 'dialog']);
    assert.equal(routed.code, 3);
    assert.match(routed.stderr, /^Waiting on the user \(a permission prompt or a dialog\): dialog$/m, 'only the dialog is the user\'s');
    assert.match(
      routed.stderr,
      /^worker is waiting on the orchestrator \(its reply ended with a question or a wait\), not on the user; answer it from its task and the decisions with: bulbboard send worker -- <text>; pass it on only when it is the user's: bulbboard ask-person worker "<question>"$/m,
    );
    assert.doesNotMatch(routed.stderr, /asked a question in its reply/);
    const routedList = await cli(['sessions']);
    assert.match(routedList.stdout, /^worker\s+aaaa1111\s+waiting on the orchestrator\s+background\s+app/m);
    assert.doesNotMatch(routedList.stdout, /^worker .*asked you a question/m);
  });

  // Claude Code calls a worker "blocked" after "Waiting for step 2." while a shell it started still runs: wait exited 3
  // "asked a question" twice in a row on it, so an orchestrator's watcher on a working worker fired at once.
  it('does not take a reply that asks nothing, with a shell still running, for a question; a reply that asks is one', async () => {
    const context = { model: 'claude-opus-5-5', effort: null, tokens: 120_400, at: 1 };
    const job = { id: 'aaaa1111', state: 'blocked', detail: '', tempo: 'idle', needs: null, inFlight: { tasks: 1, kinds: ['local_bash'] }, sessionId: null, conversation: null, name: null, cwd: null, cliVersion: null, createdAt: null, updatedAt: null };
    const blocked = (openQuestion: boolean) =>
      apiSession(sessionView(parseAgents(JSON.stringify([{ pid: 1, id: 'aaaa1111', cwd: '/code/app', kind: 'background', sessionId: 'aaaa1111-0000-4000-8000-000000000000', status: 'idle', state: 'blocked' }])).sessions[0]!, { ...NO_READING, context, openQuestion }, null, job), { name: 'worker', repo: 'app' }) as FakeSession;

    fake.script = [[blocked(false)]];
    const waited = await cli(['wait', 'worker']);
    assert.equal(waited.code, 0, waited.stderr);
    assert.match(waited.stdout, /^worker: idle, its turn is done; still running in the background: a shell command$/m);
    assert.doesNotMatch((await cli(['sessions'])).stdout, /asked you a question/);

    fake.script = [[blocked(true)]];
    const asked = await cli(['wait', 'worker']);
    assert.equal(asked.code, 3);
    assert.match(asked.stderr, /^worker asked a question in its reply/m);
  });

  // A queued wake that fails leaves the session listed as stopped, which wait read as settled and sessions showed
  // with no word of why it never ran (a wake that found no conversation, an untrusted folder).
  it('tells a queued wake that failed, with its reason, in wait and sessions, until the session runs or starts again', async () => {
    const stopped = session({ name: 'worker', live: false, activity: 'stopped', startedAt: 100 });
    const failure = { key: 'q-0000000a', name: 'worker', kind: 'wake', ok: false, at: 200, message: 'worker stopped before its first reply, so it has no conversation to continue.' };
    fake.queueFailed = [failure];
    fake.script = [[stopped]];
    const waited = await cli(['wait', 'worker']);
    assert.equal(waited.code, 2);
    assert.equal(waited.stderr.trim(), `worker was queued but could not wake: ${failure.message}`);
    assert.match((await cli(['sessions'])).stdout, new RegExp(`^worker: the queued wake did not run: ${failure.message}$`, 'm'));
    assert.equal((await cli(['wait', 'aaaa1111'])).code, 2, 'asked for by its id');

    // Every kind of queued work is told as its own outcome (exit 2, the reason), never as the older stopped session of the name.
    for (const [kind, verb] of [['start', 'start'], ['review', 'start'], ['model', 'switch its model']]) {
      fake.queueFailed = [{ ...failure, kind, message: 'refused by the config guard: .claude/settings.json changed.' }];
      const refused = await cli(['wait', 'worker']);
      assert.equal(refused.code, 2, kind);
      assert.equal(refused.stderr.trim(), `worker was queued but could not ${verb}: refused by the config guard: .claude/settings.json changed.`, kind);
      assert.doesNotMatch(refused.stdout, /stopped/, kind);
    }
    fake.queueFailed = [failure];

    // The session woke afterwards (or started again): the failure is behind it.
    for (const later of [session({ name: 'worker', id: 'bbbb2222', startedAt: 300, activity: 'idle' }), session({ name: 'worker', id: 'cccc3333', live: false, activity: 'stopped', startedAt: 300 })]) {
      fake.script = [[stopped, later]];
      assert.equal((await cli(['wait', 'worker'])).code, 0, JSON.stringify(later));
      assert.doesNotMatch((await cli(['sessions'])).stdout, /did not run/);
    }
    // Still queued again: waiting, not failed.
    fake.script = [[stopped, session({ name: 'worker', id: null as unknown as string, live: false, activity: 'queued', startedAt: null, queued: { since: 250, why: 'x', kind: 'wake' } })]];
    assert.doesNotMatch((await cli(['sessions'])).stdout, /did not run/);
  });

  // Two reviews queued behind others: wait returned "stopped", exit 0, at the moment the queue started them. Between the
  // queue and the session list the server lists the name as queued ("arriving"), while an older stopped session of the
  // name (a review of the same branch before) is still listed.
  it('keeps waiting on a name that is queued, or started and not listed running yet, and reports the session once it ran', async () => {
    const older = session({ name: 'review', id: 'aaaa1111', live: false, activity: 'stopped', startedAt: 100 });
    const queued = (why: string) => session({ name: 'review', id: null as unknown as string, live: false, activity: 'queued', startedAt: null, queued: { since: 250, why, kind: 'review' } });
    const running = session({ name: 'review', id: 'bbbb2222', startedAt: 300, activity: 'busy' });
    const done = session({ name: 'review', id: 'bbbb2222', startedAt: 300, activity: 'idle' });
    // Each list is read once, the last repeats: a wait that settles early leaves lists unread.
    const lists = [[older, queued('The Mac is busy.')], [older, queued('The Mac is busy.')], [older, queued('It started; Bulbboard does not list it as running yet.')], [older, queued('It started; Bulbboard does not list it as running yet.')], [older, running], [older, done]];
    fake.script = lists.map((l) => [...l]);
    const waited = await cli(['wait', 'review'], { BULBBOARD_POLL_SECONDS: '0.05' });
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), 'review: idle');
    assert.equal(fake.script.length, 1, 'it read every list up to the one that shows the session finished');
  });

  it('tells a question in a reply from a dialog as the server sends them, not only as a fake one would', async () => {
    // Both blocked after a reply; Claude Code has a dialog open only on the second (status "waiting").
    const context = { model: 'claude-opus-5-5', effort: null, tokens: 120_400, at: 1 };
    const blocked = (id: string, status: string) =>
      sessionView({ ...parseAgents(JSON.stringify([{ pid: 1, id, cwd: '/code/app', kind: 'background', sessionId: `${id}-0000-4000-8000-000000000000`, status, state: 'blocked' }])).sessions[0]! }, { ...NO_READING, context }, null);
    fake.script = [[apiSession(blocked('aaaa1111', 'idle'), { name: 'asker', repo: 'app' }), apiSession(blocked('eeee5555', 'waiting'), { name: 'dialog', repo: 'app' })] as FakeSession[]];

    const waited = await cli(['wait', 'asker', 'dialog']);
    assert.equal(waited.code, 3);
    assert.match(waited.stderr, /^Waiting on the user \(a permission prompt or a dialog\): dialog$/m, 'only the dialog');
    assert.match(waited.stderr, /^asker asked a question in its reply; answer it with: bulbboard send asker -- <text>$/m);

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^asker\s+aaaa1111\s+asked you a question\s+background\s+app/m);

    assert.equal(apiSession(blocked('aaaa1111', 'idle'), { name: 'asker', repo: 'app' }).askedTo, 'person', 'a read nobody routed is the person\'s');
    assert.equal(apiSession(blocked('eeee5555', 'waiting'), { name: 'dialog', repo: 'app' }).askedTo, null, 'a dialog is asked of nobody');
    // The server's own words for a worker the orchestrator answers first (apiSession's askedTo).
    fake.script = [[apiSession({ ...blocked('aaaa1111', 'idle'), askedTo: 'orchestrator' }, { name: 'asker', repo: 'app' }) as FakeSession]];
    assert.match((await cli(['sessions'])).stdout, /^asker\s+aaaa1111\s+waiting on the orchestrator\s+background\s+app/m);
    assert.match((await cli(['wait', 'asker'])).stderr, /^asker is waiting on the orchestrator /m);
  });

  // 2026-11-17: a worker whose first reply ran `git push` sat at the ask rule's permission prompt while
  // sessions said "ready for a task" and wait exited 0. Claude Code (2.1.326) reports the prompt open
  // (status "waiting"), and the transcript has the task but no reply yet (asked-in-text.test.ts).
  it('waits on the user for a permission prompt in the first reply, as the server sends it, and names it', async () => {
    const [listedAs] = parseAgents(await readFixture('claude-agents.ask-rule.synthetic.json')).sessions;
    const view = sessionView(listedAs!, { ...NO_READING, firstPrompt: 'Run exactly this one command: git push' }, null);
    fake.script = [[apiSession(view, { name: 'pusher', repo: 'app' }) as FakeSession]];

    const waited = await cli(['wait', 'pusher']);
    assert.equal(waited.code, 3, waited.stdout);
    assert.equal(waited.stderr.trim(), 'Waiting on the user (a permission prompt or a dialog): pusher (permission prompt)');

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^pusher\s+7b38e2a1\s+waiting on you\s+background\s+app/m);

    // The server refuses it (asked-in-text.test.ts); send --wait then says it waits on the user, not 4.
    const sent = await cli(['send', 'pusher', '--wait', '--', '1']);
    assert.equal(sent.code, 3, 'refused, and it waits on the user');
    assert.match(sent.stdout, /^pusher: not sent: /m);
    assert.match(sent.stderr, /^Waiting on the user \(a permission prompt or a question\): pusher$/m);
  });

  // 2026-11-24: five workers sat on Claude Code's startup dialog (a repo's .mcp.json to approve); sessions
  // said "stopped" and wait would have ended without a word. Only the job file says they wait on a person.
  it('waits on the user for a session stuck on a startup dialog, with the reason and how to reach it, as the server sends it', async () => {
    const [listedAs] = parseAgents(await readFixture('claude-agents.startup-dialog.synthetic.json')).sessions;
    const jobs = fileURLToPath(new URL('./fixtures/jobs', import.meta.url));
    const view = sessionView(listedAs!, NO_READING, null, jobFileMatters(listedAs!) ? await readJob(jobs, listedAs!.id!) : null);
    fake.script = [[apiSession(view, { name: 'mcp-worker', repo: 'app' }) as FakeSession]];

    const waited = await cli(['wait', 'mcp-worker']);
    assert.equal(waited.code, 3, waited.stdout);
    assert.equal(waited.stderr.trim(), 'Waiting on the user (a permission prompt or a dialog): mcp-worker (startup dialog: open this session to continue setup; claude attach a4b8c2d6)');

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^mcp-worker\s+a4b8c2d6\s+waiting on you\s+background\s+app/m);
  });

  // 2026-11-13 ~21:47: a wait on a worker started seconds before exited 0 "idle" before its first turn.
  it('waits for a worker started with a task that has not begun its first turn, as the server sends it', async () => {
    const [listedAs] = parseAgents(JSON.stringify([{ pid: 1, id: 'aaaa1111', cwd: '/code/app', kind: 'background', sessionId: 'aaaa1111-0000-4000-8000-000000000000', status: 'idle', state: 'idle', startedAt: Date.now() - 3_000 }])).sessions;
    fake.script = [[apiSession(sessionView(listedAs!, NO_READING, null), { name: 'worker', repo: 'app' }) as FakeSession]];
    const waited = await cli(['wait', 'worker', '--timeout', '1'], { BULBBOARD_POLL_SECONDS: '0.2' });
    assert.equal(waited.code, 1, waited.stdout);
    assert.match(waited.stderr, /Still working after 1 s: worker/);
  });

  it('counts a session waiting on others, or on its first task, as settled', async () => {
    fake.script = [[session({ activity: 'busy', waitingOn: 'review of PR #4' }), session({ name: 'new', id: 'cccc3333', activity: 'waiting', fresh: true })]];
    const { code, stdout } = await cli(['wait', 'worker', 'new']);
    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'worker: waiting on review of PR #4\nnew: ready for a task');
  });

  it('counts a session stopped at the plan limit as settled, says it waits for the reset, and lists it apart', async () => {
    const text = "You've hit your 5-hour limit · resets 12:10pm (Europe/Warsaw)";
    fake.script = [
      [
        session({ activity: 'limited', limit: { text, resetsAt: Date.now() + 3_600_000 } }),
        session({ name: 'reset', id: 'dddd4444', activity: 'limited', limit: { text, resetsAt: Date.now() - 60_000 } }),
      ],
    ];
    const waited = await cli(['wait', 'worker', 'reset']);
    assert.equal(waited.code, 0, waited.stderr);
    const lines = waited.stdout.trim().split('\n');
    assert.match(lines[0]!, /^worker: stopped at the plan limit, waiting for the reset at \d.*$/);
    assert.equal(lines[1], 'reset: stopped at the plan limit, which has reset; send it a message to continue');

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^worker\s+aaaa1111\s+plan limit until \d.*?\s+background\s+app/m);
    assert.match(listed.stdout, /^reset\s+dddd4444\s+plan limit, reset\s+background\s+app/m);
  });

  it('says when an idle session ended its turn at the plan limit, with the reset, in sessions and wait', async () => {
    fake.script = [
      [
        session({ name: 'orch', activity: 'idle', endedAtLimit: { window: 'fiveHour', usedPercent: 100, resetsAt: Date.now() + 3_600_000 } }),
        session({ name: 'reset', id: 'dddd4444', activity: 'idle', endedAtLimit: { window: 'fiveHour', usedPercent: 100, resetsAt: Date.now() - 60_000 } }),
      ],
    ];
    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^orch\s+aaaa1111\s+idle at the plan limit until \d.*?\s+background\s+app/m);
    assert.match(listed.stdout, /^reset\s+dddd4444\s+idle at the plan limit, reset\s+background\s+app/m);

    const waited = await cli(['wait', 'orch', 'reset']);
    assert.equal(waited.code, 0, waited.stderr);
    const lines = waited.stdout.trim().split('\n');
    assert.match(lines[0]!, /^orch: idle, its turn ended with the 5-hour limit at 100%; the limit resets at \d.*$/);
    assert.equal(lines[1], 'reset: idle, its turn ended with the 5-hour limit at 100%; the limit has reset');
  });

  it('shows where a stopped worker stands, in the fenced block the server made, under `sessions` and `wait`', async () => {
    const line = 'last tool: Edit src/x.ts · worktree: 3 uncommitted files · open question';
    const block = `[Bulbboard data abc: where a worker stopped.]\n${line}\n[End of Bulbboard data abc: where a worker stopped]`;
    fake.script = [[session({ activity: 'interrupted', apiError: 'API Error: x', where: line, whereBlock: block }), session({ name: 'calm', id: 'bbbb2222', activity: 'idle' })]];

    const sessions = (await cli(['sessions'])).stdout;
    assert.ok(sessions.includes(`worker, where it stopped:\n${block}`), sessions);
    assert.equal(sessions.match(/where it stopped/g)?.length, 1, 'only the worker that stopped');

    const waited = await cli(['wait', 'worker']);
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), `worker: stopped on an API error (API Error: x); send it a message to continue\n${block}`);
  });

  it('counts a session stopped on an API error as settled, says how to continue it, and lists it apart', async () => {
    const apiError = 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.';
    fake.script = [[session({ activity: 'interrupted', apiError })]];
    const waited = await cli(['wait', 'worker']);
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), `worker: stopped on an API error (${apiError}); send it a message to continue`);

    const listed = await cli(['sessions']);
    assert.match(listed.stdout, /^worker\s+aaaa1111\s+API error\s+background\s+app/m);
  });

  it('counts a session whose turn is done while a command it started still runs as settled, and says so', async () => {
    // As GET /api/sessions gives it: claude agents says busy, its job file says done and idle (test/background-task.test.ts).
    const [listed] = parseAgents(await readFixture('claude-agents.background-task.synthetic.json')).sessions;
    const jobs = fileURLToPath(new URL('./fixtures/jobs', import.meta.url));
    const view = sessionView(listed!, NO_READING, null, jobFileMatters(listed!) ? await readJob(jobs, listed!.id!) : null);
    fake.script = [[{ ...apiSession(view, { name: 'sessions2', repo: 'app' }), contextTokens: 120_400 } as FakeSession]];

    // Under load the first answer comes after the second the wait was given (the CLI's lsof alone took
    // seconds): a settled reading at the deadline gets the second reading it needs, not "Still working".
    fake.lateAnswers = [1_200];
    const waited = await cli(['wait', 'sessions2', '--timeout', '1']);
    assert.equal(waited.code, 0, waited.stderr);
    assert.equal(waited.stdout.trim(), 'sessions2: idle, its turn is done; still running in the background: a shell command');

    const sessions = await cli(['sessions']);
    assert.match(sessions.stdout, /^sessions2\s+c3a51f07\s+idle, in background: a shell command\s+background\s+app\s+120k\s+-\s+unknown$/m);

    // The words come from the server (leftRunningWords in src/state.ts); the CLI shows them as they are.
    fake.script = [[session({ name: 'loops', inBackground: '2 shell commands' })]];
    assert.match((await cli(['sessions'])).stdout, /^loops\s+aaaa1111\s+idle, in background: 2 shell commands\s+background/m);
  });

  it('reads a screen, marks the calling session as waiting on others, and records a guardrail', async () => {
    posted.length = 0;
    assert.equal((await cli(['read', 'worker'])).stdout, '⏺ done\n❯\n');
    assert.equal((await cli(['waiting-on', 'ci'])).code, 2, 'only inside a session');
    assert.equal((await cli(['waiting-on', 'review', 'of', '#4', '--for', '2h'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 0);
    assert.equal((await cli(['waiting-on', '--clear'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 0);
    assert.equal((await cli(['waiting-on', 'ci', '--for', 'soon'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 2);
    assert.equal((await cli(['guardrail', 'Pushed to main', '--rule', 'Branch first'])).code, 0);
    assert.equal((await cli(['model', 'worker', 'sonnet', '--effort', 'low'])).code, 0);
    assert.deepEqual(
      posted.map((p) => [p.path.replace('/api/actions/', ''), p.body]),
      [
        ['sessions.read', { session: 'worker' }],
        ['sessions.waitingOn', { what: 'review of #4', minutes: 120 }],
        ['sessions.waitingOn', { clear: true }],
        ['guardrails.add', { mistake: 'Pushed to main', rule: 'Branch first' }],
        ['sessions.model', { session: 'worker', model: 'sonnet', effort: 'low' }],
      ],
    );
  });

  it('answers to listen for read and to hold for waiting-on, and says so in the help: the old verbs stay', async () => {
    posted.length = 0;
    assert.equal((await cli(['listen', 'worker'])).stdout, '⏺ done\n❯\n', 'listen shows what read shows');
    assert.equal((await cli(['listen'])).code, 2, 'and is refused the same way without a session');
    assert.equal((await cli(['hold', 'ci'])).code, 2, 'hold, like waiting-on, only inside a session');
    assert.equal((await cli(['hold', 'review', 'of', '#4', '--for', '2h'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 0);
    assert.equal((await cli(['hold', '--clear'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 0);
    assert.equal((await cli(['hold', 'ci', '--for', 'soon'], { CLAUDE_CODE_SESSION_ID: 'sess-1' })).code, 2);
    assert.deepEqual(
      posted.map((p) => [p.path.replace('/api/actions/', ''), p.body]),
      [
        ['sessions.read', { session: 'worker' }],
        ['sessions.waitingOn', { what: 'review of #4', minutes: 120 }],
        ['sessions.waitingOn', { clear: true }],
      ],
    );
    const help = (await cli(['help'])).stdout;
    assert.match(help, /^ {2}read <session> /m, 'the old verbs are still listed');
    assert.match(help, /^ {2}listen <session> +the same command as read/m);
    assert.match(help, /^ {2}waiting-on <what> /m);
    assert.match(help, /^ {2}hold <what> \[--for 90m\] +the same command as waiting-on/m);
    assert.match(help, /^ {2}hold --clear/m);
  });

});
