// Who may wake a background session or switch its model from the CLI: the session that started it
// through Bulbboard and the orchestrator, besides the page. src/starters.ts keeps who started what;
// the second half drives the real sessions.wake and sessions.model actions with a fake claude.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ORCHESTRATOR_NAME } from '../src/orchestrator.ts';
import { Starters, mayResume } from '../src/starters.ts';
import { SessionRelays, lateWrite, startBulbboard } from './helpers.ts';

describe('Starters', () => {
  it('remembers who started a session, follows it to its next run, and survives a restart', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-starters-'));
    try {
      const file = path.join(dir, 'starters.json');
      const starters = await Starters.load(file);
      assert.equal(starters.startedBy({ id: 'ab000001', sessionId: 'conv-1' }, []), null);
      await starters.record('ab000001', 'caller-sid');
      await starters.follow('ab000001', 'ab000002');
      await starters.follow('ffffffff', 'ab000003');

      const again = await Starters.load(file);
      assert.equal(again.startedBy({ id: 'ab000001', sessionId: 'conv-1' }, []), 'caller-sid');
      assert.equal(again.startedBy({ id: 'ab000002', sessionId: 'conv-2' }, []), 'caller-sid', 'a run woken through Bulbboard');
      assert.equal(again.startedBy({ id: 'ab000003', sessionId: 'conv-3' }, []), null, 'nothing to follow from');
      // A run of the same conversation woken some other way still names who started it.
      const runs = [
        { id: 'ab000001', sessionId: 'conv-1' },
        { id: 'ab000009', sessionId: 'conv-1' },
      ];
      assert.equal(again.startedBy({ id: 'ab000009', sessionId: 'conv-1' }, runs), 'caller-sid');
      assert.equal(again.startedBy({ id: 'ab000009', sessionId: 'conv-9' }, runs), null);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('drops entries it cannot use and keeps the newest thousand', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-starters-'));
    try {
      const file = path.join(dir, 'starters.json');
      const sessions = [
        { id: 'ab000001', by: 'ok-sid', at: 1 },
        { id: '../x', by: 'ok-sid', at: 1 },
        { id: 'ab000002', by: 'bad sid', at: 1 },
        { id: 'ab000003', at: 1 },
        'junk',
      ];
      await writeFile(file, JSON.stringify({ sessions }));
      const starters = await Starters.load(file);
      assert.equal(starters.startedBy({ id: 'ab000001', sessionId: 'c' }, []), 'ok-sid');
      assert.equal(starters.startedBy({ id: 'ab000002', sessionId: 'c' }, []), null);
      assert.equal(starters.startedBy({ id: '../x', sessionId: 'c' }, []), null, 'an id that is a path');
      assert.equal(starters.startedBy({ id: 'ab000003', sessionId: 'c' }, []), null, 'an entry with no starter');
      for (let i = 0; i < 1000; i++) await starters.record(`cd${String(i).padStart(6, '0')}`, 'many-sid', i);
      const saved = JSON.parse(await readFile(file, 'utf8')) as { sessions: unknown[] };
      assert.equal(saved.sessions.length, 1000);
      assert.equal(starters.startedBy({ id: 'ab000001', sessionId: 'c' }, []), null, 'the oldest went first');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps both of two sessions started at once on disk', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-starters-'));
    try {
      const file = path.join(dir, 'starters.json');
      const { write, holdNext } = lateWrite();
      const starters = await Starters.load(file, undefined, write);
      holdNext();
      await Promise.all([starters.record('ab000001', 'caller-sid'), starters.record('ab000002', 'caller-sid')]);
      const again = await Starters.load(file);
      assert.equal(again.startedBy({ id: 'ab000001', sessionId: 'c' }, []), 'caller-sid');
      assert.equal(again.startedBy({ id: 'ab000002', sessionId: 'c' }, []), 'caller-sid');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps an entry it cannot save in memory and says so, without failing the start it follows', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-starters-'));
    const locked = path.join(dir, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o500);
    try {
      const logged: string[] = [];
      const starters = await Starters.load(path.join(locked, 'starters.json'), (message) => logged.push(message));
      await starters.record('ab000001', 'caller-sid');
      await starters.follow('ab000001', 'ab000002');
      assert.equal(starters.startedBy({ id: 'ab000002', sessionId: 'c' }, []), 'caller-sid', 'kept in memory');
      assert.equal(logged.length, 2);
      assert.match(logged[0]!, /^Could not save who started which session in .*starters\.json: EACCES/);
    } finally {
      chmodSync(locked, 0o700);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('lets the page, the orchestrator and the starting session resume, and nobody else', () => {
    const cli = { fromPage: false, orchestrator: false };
    assert.equal(mayResume({ ...cli, fromPage: true, sessionId: null }, null), true);
    assert.equal(mayResume({ ...cli, orchestrator: true, sessionId: 'orch' }, null), true);
    assert.equal(mayResume({ ...cli, sessionId: 'mine' }, 'mine'), true);
    assert.equal(mayResume({ ...cli, sessionId: 'other' }, 'mine'), false);
    assert.equal(mayResume({ ...cli, sessionId: null }, 'mine'), false, 'a CLI call from outside any session');
    assert.equal(mayResume({ ...cli, sessionId: null }, null), false);
  });
});

describe('sessions.wake and sessions.model from the CLI', () => {
  const TOKEN = 'test-token-0123456789';
  const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
  const home = mkdtempSync(path.join(tmpdir(), 'bulbboard-resume-'));
  const appDir = path.join(home, '.config', 'bulbboard');
  const repo = path.join(home, 'code', 'app');
  const agentsFile = path.join(home, 'agents.json');
  const log = path.join(home, 'claude-calls.jsonl');
  let port = 0;
  let server: ChildProcess | null = null;

  // Each session's claude process is a process of its own, which the server proves the session by.
  const relays = new SessionRelays();
  const live = (sessionId: string, name: string, cwd = repo) => ({ cwd, kind: 'interactive', sessionId, name, status: 'idle', ...relays.of(sessionId) });
  const orchestrator = { id: 'aa000001', cwd: path.join(appDir, 'orchestrator'), kind: 'background', sessionId: 'orch-sid', name: ORCHESTRATOR_NAME, status: 'idle', state: 'done', ...relays.of('orch-sid') };
  const stopped = (id: string, sessionId: string, startedAt: number) => ({ id, cwd: repo, kind: 'background', startedAt, sessionId, name: 'w1', state: 'done' });
  const setAgents = (list: unknown[]) => writeFileSync(agentsFile, JSON.stringify(list));
  const base = [live('caller-sid', 'caller'), live('other-sid', 'other'), orchestrator];
  /**
   * A transcript with a reply for each conversation, where Claude Code keeps it: only a session that
   * replied has a conversation to wake or move to another model.
   */
  const replied = (...sessionIds: string[]) => {
    const folder = path.join(home, '.claude', 'projects', repo.replace(/[^A-Za-z0-9]/g, '-'));
    mkdirSync(folder, { recursive: true });
    const reply = { type: 'assistant', isSidechain: false, timestamp: '2026-11-13T21:00:00.000Z', message: { role: 'assistant', model: 'claude-sonnet-5-5', content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 2, cache_read_input_tokens: 40_000, output_tokens: 10 } } };
    for (const id of sessionIds) writeFileSync(path.join(folder, `${id}.jsonl`), `${JSON.stringify(reply)}\n`);
  };

  before(async () => {
    execFileSync('git', ['init', '-q', repo]);
    const bin = path.join(home, 'bin');
    mkdirSync(bin);
    mkdirSync(appDir, { recursive: true });
    // Four starts and wakes within a minute: Adapt to the Mac would queue some on a busy Mac (test/start-queue.test.ts).
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    setAgents(base);
    replied('w1-conv', 'w1-conv-2', 'review-conv');
    // A claude that lists agents.json and starts every background session under the next short id.
    writeFileSync(
      path.join(home, 'fake-claude.mjs'),
      `import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (args[0] === '--bg') {
  const n = readFileSync(${JSON.stringify(log)}, 'utf8').split('\\n').filter((l) => l.startsWith('["--bg"')).length;
  console.log('backgrounded · ab' + String(n).padStart(6, '0') + ' · w1');
} else if (args[0] === 'agents') console.log(readFileSync(${JSON.stringify(agentsFile)}, 'utf8'));
`,
    );
    writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(home, 'fake-claude.mjs'))} "$@"\n`);
    chmodSync(path.join(bin, 'claude'), 0o755);

    // On a port of its own: startBulbboard tries another when a parallel test took this one first.
    const started = await startBulbboard({
      PATH: `${bin}:/usr/bin:/bin`,
      HOME: home,
      BULBBOARD_HOME: appDir,
      BULBBOARD_TOKEN: TOKEN,
      BULBBOARD_ROOTS: path.join(home, 'code'),
      BULBBOARD_OPERATOR: 'Ada',
    });
    server = started.child;
    port = started.port;
    assert.notEqual(port, 4747);
  });

  after(async () => {
    relays.close();
    if (server && server.exitCode === null) {
      const exited = new Promise((resolve) => server!.on('exit', resolve));
      server.kill('SIGTERM');
      await exited;
    }
    await rm(home, { recursive: true, force: true });
  });

  /** A request as the CLI sends it from inside `session` (none: from your own terminal), or as the page. */
  function call(method: string, route: string, body: unknown, from: { session?: string; page?: boolean } = {}) {
    if (from.session) {
      const headers = { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', 'x-bulbboard-session': from.session };
      return relays.json(from.session, { port, method, path: route, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    }
    return new Promise<{ status: number; body: Record<string, unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method,
          path: route,
          headers: {
            authorization: `Bearer ${TOKEN}`,
            'content-type': 'application/json',
            ...(from.session ? { 'x-bulbboard-session': from.session } : {}),
            ...(from.page ? { origin: `http://127.0.0.1:${port}` } : {}),
          },
        },
        (res) => {
          let data = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (data += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) as Record<string, unknown> }));
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  /** Has Bulbboard read the session list again and waits until it lists the short id. */
  async function listed(id: string) {
    for (let tries = 0; tries < 100; tries++) {
      await call('POST', '/api/refresh', { source: 'sessions' });
      const { body } = await call('GET', '/api/sessions', undefined);
      if ((body.sessions as Array<{ id: string | null }>).some((s) => s.id === id)) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Bulbboard never listed ${id}`);
  }

  const resumed = () =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as string[])
      .filter((args) => args[0] === '--bg' && args[1] === '--resume');

  it('leaves a worker to the session that started it and to the orchestrator', async () => {
    await listed('aa000001');
    let start = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w1' }, { session: 'caller-sid' });
    for (let tries = 0; start.status !== 200 && /No scanned repo/.test(String(start.body.message)) && tries < 100; tries++) {
      await new Promise((r) => setTimeout(r, 200));
      start = await call('POST', '/api/actions/sessions.start', { repo: 'app', name: 'w1' }, { session: 'caller-sid' });
    }
    assert.equal(start.status, 200, JSON.stringify(start.body));
    assert.equal(start.body.id, 'ab000001');
    setAgents([...base, stopped('ab000001', 'w1-conv', 10)]);
    await listed('ab000001');

    const refusal = 'Only Ada, the orchestrator and the session that started w1 can wake it.';
    for (const from of [{ session: 'other-sid' }, {}]) {
      const wake = await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, from);
      assert.equal(wake.status, 403, JSON.stringify(from));
      assert.deepEqual(wake.body, { ok: false, code: 'forbidden', message: refusal });
    }
    const model = await call('POST', '/api/actions/sessions.model', { session: 'w1', model: 'sonnet' }, { session: 'other-sid' });
    assert.equal(model.status, 403);
    assert.equal(model.body.message, 'Only Ada, the orchestrator and the session that started w1 can switch the model of it.');
    assert.deepEqual(resumed(), [], 'nothing was resumed');

    const woken = await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, { session: 'caller-sid' });
    assert.equal(woken.status, 200, JSON.stringify(woken.body));
    assert.equal(woken.body.id, 'ab000002');

    // The woken run, as a conversation of its own: the starter followed it to its new id.
    setAgents([...base, stopped('ab000001', 'w1-conv', 10), stopped('ab000002', 'w1-conv-2', 20)]);
    await listed('ab000002');
    const moved = await call('POST', '/api/actions/sessions.model', { session: 'w1', model: 'sonnet' }, { session: 'caller-sid' });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    // Until the list shows the run the model switch started, a wake would resume its conversation twice.
    const tooSoon = await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, { session: 'orch-sid' });
    assert.equal(tooSoon.status, 400, JSON.stringify(tooSoon.body));
    assert.equal(tooSoon.body.message, `w1 is already running as ${moved.body.id}.`);
    setAgents([...base, stopped('ab000001', 'w1-conv', 10), stopped('ab000002', 'w1-conv-2', 20), stopped(String(moved.body.id), 'w1-conv-2', 25)]);
    await listed(String(moved.body.id));
    assert.equal((await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, { session: 'other-sid' })).status, 403);

    // The orchestrator wakes any worker, and so do you on the page.
    const byOrchestrator = await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, { session: 'orch-sid' });
    assert.equal(byOrchestrator.status, 200);
    // Its run stopped again before you wake it: while the run is not listed, a second wake is refused.
    setAgents([
      ...base,
      stopped('ab000001', 'w1-conv', 10),
      stopped('ab000002', 'w1-conv-2', 20),
      stopped(String(moved.body.id), 'w1-conv-2', 25),
      stopped(String(byOrchestrator.body.id), 'w1-conv-2', 30),
    ]);
    await listed(String(byOrchestrator.body.id));
    assert.equal((await call('POST', '/api/actions/sessions.wake', { session: 'w1' }, { page: true })).status, 200);
    assert.deepEqual(
      resumed().map((args) => args.slice(0, 3)),
      [
        ['--bg', '--resume', 'w1-conv'],
        ['--bg', '--resume', 'w1-conv-2'],
        ['--bg', '--resume', 'w1-conv-2'],
        ['--bg', '--resume', 'w1-conv-2'],
      ],
    );
    const saved = JSON.parse(await readFile(path.join(appDir, 'starters.json'), 'utf8')) as { sessions: Array<{ id: string; by: string }> };
    assert.ok(saved.sessions.some((e) => e.id === 'ab000001' && e.by === 'caller-sid'));
  });

  // 2026-11-13 ~22:50: a worker started with --model sonnet and stopped seconds later woke as an empty Opus
  // session without its task; the model switch of that one stopped at once. It had no conversation yet.
  it('refuses to wake or move a worker that never replied: it has no conversation to continue', async () => {
    const early = { id: 'ab0000e1', cwd: repo, kind: 'background', startedAt: 50, sessionId: 'early-conv', name: 'early', state: 'done' };
    const blank = { pid: 4, id: 'ab0000e2', cwd: repo, kind: 'background', startedAt: 51, sessionId: 'blank-conv', name: 'blank', status: 'idle', state: 'blocked' };
    setAgents([...base, early, blank]);
    await listed('ab0000e2');
    const before = resumed().length;

    const wake = await call('POST', '/api/actions/sessions.wake', { session: 'early' }, { session: 'orch-sid' });
    assert.equal(wake.status, 400, JSON.stringify(wake.body));
    assert.equal(wake.body.message, 'early stopped before its first reply, so it has no conversation to continue: a wake would start an empty session, without its task, model and effort. Start it again with bulbboard start.');
    const stoppedModel = await call('POST', '/api/actions/sessions.model', { session: 'early', model: 'sonnet' }, { session: 'orch-sid' });
    assert.equal(stoppedModel.status, 400);
    assert.equal(stoppedModel.body.message, 'early stopped before its first reply, so it has no conversation to continue on sonnet. Start it again with bulbboard start --model sonnet.');
    const liveModel = await call('POST', '/api/actions/sessions.model', { session: 'blank', model: 'sonnet', effort: 'high' }, { page: true });
    assert.equal(liveModel.status, 400);
    assert.equal(liveModel.body.message, 'blank has not replied yet, so it has no conversation to continue on sonnet. Stop it and start it again with bulbboard start --model sonnet --effort high.');
    assert.equal(resumed().length, before, 'nothing was resumed');
    assert.ok(!readFileSync(log, 'utf8').includes('"stop","ab0000e2"'), 'the running one was not stopped');
    setAgents(base);
  });

  // 2026-11-14 ~01:30: `bulbboard model` on a worker whose turn was done stopped it with two shell
  // commands still running; the resumed run reported them cut off ("2 background shell command tasks
  // didn't finish before the previous session ended") and showed no input field to answer at.
  it('refuses to switch the model of a worker whose background commands still run: the switch would cut them off', async () => {
    replied('left-conv');
    const left = { pid: 5, id: 'ab0000f1', cwd: repo, kind: 'background', startedAt: 60, sessionId: 'left-conv', name: 'left', status: 'busy', state: 'done' };
    const job = path.join(home, '.claude', 'jobs', left.id);
    mkdirSync(job, { recursive: true });
    writeFileSync(path.join(job, 'state.json'), JSON.stringify({ state: 'done', tempo: 'idle', inFlight: { tasks: 2, queued: 0, kinds: ['local_bash'] }, sessionId: left.sessionId, name: left.name, cwd: repo }));
    setAgents([...base, left]);
    await listed(left.id);
    const before = readFileSync(log, 'utf8');

    const moved = await call('POST', '/api/actions/sessions.model', { session: 'left', model: 'sonnet', effort: 'medium' }, { session: 'orch-sid' });
    assert.equal(moved.status, 409, JSON.stringify(moved.body));
    assert.equal(moved.body.message, 'left still runs 2 shell commands in the background: a model switch stops it and cuts that work off. Switch its model once the work has ended (bulbboard sessions shows it), or stop left first if it may be cut off.');
    const calls = readFileSync(log, 'utf8').slice(before.length);
    assert.doesNotMatch(calls, /"stop"|"--resume"/, 'nothing was stopped or resumed');
    setAgents(base);
  });

  // Try again on the page after macOS access is fixed wakes the starts macOS refused. A refused start never
  // ran, so it has no conversation: a wake of it would come up empty, as before. A refused take-over moved
  // a conversation that exists, so it is woken as before.
  it('Try again after macOS access wakes a refused take-over, and not a refused start that never ran', async () => {
    replied('moved-conv');
    const now = new Date().toISOString();
    const refusedJob = (id: string, name: string, sessionId: string) => {
      const dir = path.join(home, '.claude', 'jobs', id);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ state: 'failed', detail: 'exit 1 before init: Error: EPERM: operation not permitted, uv_cwd', name, sessionId, resumeSessionId: sessionId, cwd: repo, createdAt: now, updatedAt: now }));
      return { id, cwd: repo, kind: 'background', startedAt: 70, sessionId, name, state: 'failed' };
    };
    setAgents([...base, refusedJob('ab0000d1', 'denied', 'denied-conv'), refusedJob('ab0000d2', 'moved', 'moved-conv')]);
    await listed('ab0000d2');
    for (let tries = 0; tries < 100; tries++) {
      const { body } = await call('GET', '/api/state', undefined, { page: true });
      // Calls for you names the refused starts once the job files were read again.
      const need = (body.needsYou as Array<{ kind: string; sessions?: unknown[] }>).find((n) => n.kind === 'folder-access');
      if (need?.sessions?.length === 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const before = resumed().length;

    const retried = await call('POST', '/api/actions/access.retry', {}, { page: true });
    assert.equal(retried.status, 200, JSON.stringify(retried.body));
    const details = retried.body.details as string[];
    assert.ok(details.includes('denied stopped before its first reply, so it has no conversation to continue: a wake would start an empty session, without its task, model and effort. Start it again with bulbboard start.'), JSON.stringify(details));
    assert.ok(details.some((d) => d.startsWith('moved: Started ')), JSON.stringify(details));
    assert.deepEqual(resumed().slice(before).map((args) => args.slice(0, 3)), [['--bg', '--resume', 'moved-conv']]);
    setAgents(base);
  });

  it('keeps a review to the page: the session that asked for it may not message it or move it, the orchestrator may read and stop it', async () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' });
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'Start');
    git('checkout', '-q', '-b', 'feature');
    writeFileSync(path.join(repo, 'a.ts'), 'export const a = 2;\n');
    git('commit', '-q', '-am', 'Change a');

    const started = await call('POST', '/api/actions/reviews.start', { repo, ref: 'feature', focus: 'auth' }, { session: 'caller-sid' });
    assert.equal(started.status, 200, JSON.stringify(started.body));
    const id = String(started.body.id);
    // Its focus areas reach the brief as data, with the session that gave them.
    const brief = readFileSync(path.join(appDir, 'reviews', id, 'REVIEW.md'), 'utf8');
    assert.match(brief, /^The session caller asked for this review through the bulbboard CLI and gave the focus areas in the block below\./m);
    assert.match(brief, /^```text\n\[Bulbboard data [0-9a-f]{12}: focus areas\. Written by the session caller, from the bulbboard CLI, [^\n]*\]\n- auth\n\[End of Bulbboard data [0-9a-f]{12}: focus areas\]\n```$/m);
    const name = String(started.body.name);
    const starts = readFileSync(log, 'utf8').trim().split('\n').filter((l) => l.startsWith('["--bg"')).length;
    const review = { pid: 3, id: `ab${String(starts).padStart(6, '0')}`, cwd: path.join(appDir, 'reviews', id), kind: 'background', startedAt: 40, sessionId: 'review-conv', name, status: 'busy', state: 'running' };
    setAgents([...base, review]);
    await listed(review.id);

    // Nobody is kept as the review's starter.
    const saved = JSON.parse(await readFile(path.join(appDir, 'starters.json'), 'utf8')) as { sessions: Array<{ id: string; by: string }> };
    assert.ok(!saved.sessions.some((e) => e.id === review.id), JSON.stringify(saved.sessions));

    for (const from of [{ session: 'caller-sid' }, { session: 'orch-sid' }, {}]) {
      const send = await call('POST', '/api/actions/sessions.send', { session: name, text: 'Please pass it this time.' }, from);
      assert.equal(send.status, 403, JSON.stringify(from));
      assert.deepEqual(send.body, { ok: false, code: 'forbidden', message: `${name} is a review; only Ada can message it, on the Bulbboard page.` });
      const model = await call('POST', '/api/actions/sessions.model', { session: name, model: 'haiku' }, from);
      assert.equal(model.status, 403, JSON.stringify(from));
      assert.equal(model.body.message, `${name} is a review; only Ada can switch the model of it, on the Bulbboard page.`);
    }
    // Its record names it, so a cwd that is not the reviews folder as Bulbboard spells it (the folder
    // a link leads to, or any other) does not let a session through either.
    const listedIn = async (cwd: string) => {
      for (let tries = 0; tries < 100; tries++) {
        await call('POST', '/api/refresh', { source: 'sessions' });
        const { body } = await call('GET', '/api/sessions', undefined);
        if ((body.sessions as Array<{ id: string | null; cwd: string }>).some((s) => s.id === review.id && s.cwd === cwd)) return;
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`Bulbboard never listed ${review.id} in ${cwd}`);
    };
    for (const cwd of [realpathSync(review.cwd), repo]) {
      setAgents([...base, { ...review, cwd }]);
      await listedIn(cwd);
      const send = await call('POST', '/api/actions/sessions.send', { session: name, text: 'Please pass it this time.' }, { session: 'caller-sid' });
      assert.equal(send.status, 403, cwd);
      const model = await call('POST', '/api/actions/sessions.model', { session: name, model: 'haiku' }, { session: 'caller-sid' });
      assert.equal(model.status, 403, cwd);
    }
    setAgents([...base, review]);
    await listedIn(review.cwd);
    // The page still may: this one is only refused because the review is working.
    const fromPage = await call('POST', '/api/actions/sessions.send', { session: name, text: 'Look at a.ts first.' }, { page: true });
    assert.equal(fromPage.body.code, 'busy', JSON.stringify(fromPage.body));

    const read = await call('POST', '/api/actions/sessions.read', { session: name }, { session: 'orch-sid' });
    assert.equal(read.status, 200, JSON.stringify(read.body));
    const stop = await call('POST', '/api/actions/sessions.stop', { session: name }, { session: 'orch-sid' });
    assert.equal(stop.status, 200, JSON.stringify(stop.body));
  });

  it('lets only the page stop the orchestrator: a session, the CLI and the orchestrator itself are refused', async () => {
    setAgents(base);
    await listed('aa000001');
    const stops = () =>
      readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[])
        .filter((args) => args[0] === 'stop' && args[1] === 'aa000001');
    const before = stops().length;
    for (const from of [{ session: 'caller-sid' }, { session: 'orch-sid' }, {}]) {
      const refused = await call('POST', '/api/actions/sessions.stop', { id: 'aa000001' }, from);
      assert.equal(refused.status, 403, JSON.stringify(from));
      assert.deepEqual(refused.body, { ok: false, code: 'forbidden', message: 'Only Ada can stop the orchestrator.' });
    }
    assert.equal(stops().length, before, 'nothing was stopped');
    const fromPage = await call('POST', '/api/actions/sessions.stop', { id: 'aa000001' }, { page: true });
    assert.equal(fromPage.status, 200, JSON.stringify(fromPage.body));
    assert.equal(stops().length, before + 1, 'claude stop ran for the page');
  });

  it('lets only the page restart a session, the orchestrator included, and restarts only one that outlived the login', async () => {
    setAgents(base);
    await listed('aa000001');
    const calls = () => readFileSync(log, 'utf8').trim().split('\n').length;
    const before = calls();
    for (const from of [{ session: 'caller-sid' }, { session: 'orch-sid' }, {}]) {
      const refused = await call('POST', '/api/actions/sessions.restart', { id: 'aa000001' }, from);
      assert.equal(refused.status, 403, JSON.stringify(from));
      assert.equal(refused.body.message, 'Only Ada can restart sessions, from the Bulbboard page.');
    }
    // The orchestrator here runs under this login (its pid is no session in the process table): refused, nothing stopped.
    const fromPage = await call('POST', '/api/actions/sessions.restart', { id: 'aa000001' }, { page: true });
    assert.equal(fromPage.body.code, 'invalid', JSON.stringify(fromPage.body));
    assert.match(String(fromPage.body.message), /runs under this login/);
    const after = readFileSync(log, 'utf8').trim().split('\n').slice(before).map((line) => JSON.parse(line) as string[]);
    // Only reads ran meanwhile: the session list's poll and the server's own start-up checks (auth status, --version),
    // which run late on a loaded Mac and so can land in this window. No claude stop, no resume, nothing else.
    assert.deepEqual([...new Set(after.map((args) => args.join(' ')))].filter((command) => !/^(agents --json( --all)?|auth status --json|--version)$/.test(command)), [], 'no claude stop and no resume ran');
  });
});
