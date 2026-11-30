// A background session whose turn is over while a command it started still runs (a shell loop, a
// monitor). `claude agents` reports it busy, so Bulbboard showed it as working: a worker
// that had said it was done, but left an `until claude agents …` loop behind,
// stayed "working" for an hour; send refused it and wait never returned. Its job
// file (~/.claude/jobs/<id>/state.json) tells the two apart: state "done" and tempo "idle", with the
// command under inFlight.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOB_FILES, runCheckup } from '../src/checkup.ts';
import { SessionControl } from '../src/control.ts';
import { keepsAwake } from '../src/keepAwake.ts';
import { type JobState, parseJobState, readJob } from '../src/macAccess.ts';
import { ActivityWatch } from '../src/notify.ts';
import { type Session, parseAgents } from '../src/parsers/agents.ts';
import type { Runner } from '../src/run.ts';
import { type SessionView, finishedWithBackground, jobFileMatters, leftRunningWords, sessionView } from '../src/state.ts';
import { NO_READING } from '../src/transcripts.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

const JOBS = fileURLToPath(new URL('./fixtures/jobs', import.meta.url));
const agents = parseAgents(readFileSync(new URL('./fixtures/claude-agents.background-task.synthetic.json', import.meta.url), 'utf8')).sessions;
const listed = (id: string): Session => agents.find((s) => s.id === id)!;

/** The session as the page and the CLI see it, its job file read from the fixtures. */
async function view(id: string): Promise<SessionView> {
  const session = listed(id);
  return sessionView(session, NO_READING, null, jobFileMatters(session) ? await readJob(JOBS, id) : null);
}

describe('a background session whose turn is done while a command it started still runs', () => {
  it('is idle, with what still runs in the background, though claude agents calls it busy', async () => {
    assert.equal(listed('c3a51f07').activity, 'busy', 'claude agents alone says working');
    const done = await view('c3a51f07');
    assert.equal(done.activity, 'idle');
    assert.equal(done.inBackground, 'a shell command', 'what still runs, in words the page and the CLI show as they are');
    assert.equal(done.status, 'busy', 'what claude agents printed stays as it was');
    assert.equal(done.keepsAwake, true, 'the command it left running still needs the Mac awake');
    assert.equal(keepsAwake({ live: true, activity: 'idle', waitingOn: null, inBackground: null }), false, 'an idle session with nothing running does not');
  });

  it('takes a message: send types into it', async () => {
    const done = await view('c3a51f07');
    const calls: string[][] = [];
    const run: Runner = async (command, args) => {
      calls.push([command, ...args]);
      return result({});
    };
    const ptys = fakePtys((pty) => pty.emit('❯ '));
    const control = new SessionControl({
      run,
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [done],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    });
    assert.deepEqual(await control.send('c3a51f07', 'merged, thanks'), { ok: true, message: 'Sent to app-worker.', id: 'c3a51f07' });
    assert.deepEqual(ptys.spawned[0]?.writes, ['\x1b[200~merged, thanks\x1b[201~', '\r']);
  });
});

describe('what still runs, in words', () => {
  it('names each kind once, with a count for more than one, and calls kinds it does not know tasks', () => {
    assert.equal(leftRunningWords(['local_bash']), 'a shell command');
    assert.equal(leftRunningWords(['local_bash', 'local_bash']), '2 shell commands');
    assert.equal(leftRunningWords(['artifact_watch']), 'a task');
    assert.equal(leftRunningWords(['local_bash', 'artifact_watch', 'monitor_x']), 'a shell command and 2 tasks');
  });

  it('counts the tasks in flight when the job file names their kind once', async () => {
    const job = parseJobState('c3a51f07', JSON.stringify({ state: 'done', tempo: 'idle', inFlight: { tasks: 2, kinds: ['local_bash'] } }))!;
    assert.equal(sessionView(listed('c3a51f07'), NO_READING, null, job).inBackground, '2 shell commands');
  });
});

describe('what an idle session with a command in the background is offered', () => {
  // Its input field is free, so a fleet command may be typed into it.
  it('gets fleet commands, as any idle session does', async () => {
    const done = await view('c3a51f07');
    const ptys = fakePtys((pty) => {
      pty.emit('\x1b[2J❯ ');
      const original = pty.write;
      pty.write = (d) => {
        original(d);
        if (d === '\r') setTimeout(() => pty.emit('⎿ Reloaded: 9 plugins · 54 skills'), 10);
      };
    });
    const control = new SessionControl({
      run: async () => result({}),
      spawnPty: ptys.spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [done],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 20, attachLimitMs: 500, finishLimitMs: 300 },
    });
    const outcome = await control.fleet('/reload-plugins');
    assert.deepEqual(outcome.ok && outcome.details, ['app-worker: done']);
    assert.deepEqual(ptys.spawned[0]?.writes, ['/reload-plugins', '\r']);
  });

  // "finished" comes once, when its turn ends, not again when the command ends.
  it('is announced as finished once, when its turn ends, not when the command it left ends', async () => {
    const working = sessionView(listed('c3a51f07'), NO_READING, null, parseJobState('c3a51f07', JSON.stringify({ state: 'working', tempo: 'active' })));
    const done = await view('c3a51f07');
    const over = sessionView({ ...listed('c3a51f07'), status: 'idle', activity: 'idle' }, NO_READING, null, null);
    const watch = new ActivityWatch();
    const notices = [working, working, done, done, done, over, over].map((s) => watch.changes([{ ...s, name: s.name!, where: 'bulbboard' }], 'all'));
    assert.deepEqual(
      notices.map((n) => n.map((x) => x.title)),
      [[], [], [], ['app-worker finished'], [], [], []],
    );
  });
});

describe('the checkup on job files', () => {
  const agentsWith = (entries: unknown[]): Runner => async (_command, args) =>
    args[0] === 'agents' ? result({ stdout: JSON.stringify(entries) }) : args[0] === '--version' ? result({ stdout: '2.1.322 (Claude Code)' }) : result({ stdout: '' });
  const live = (id: string) => ({ pid: 1, id, cwd: '/code/app', kind: 'background', sessionId: `${id}-0000-4000-8000-000000000000`, status: 'idle', state: 'done' });
  const check = async (jobsDir: string, entries: unknown[]) =>
    (await runCheckup({ run: agentsWith(entries), timeoutMs: 1000, limits: null, transcripts: null, jobsDir })).checks.find((c) => c.surface === JOB_FILES);

  it('passes when the job files of live background sessions have tempo and inFlight', async () => {
    const found = await check(JOBS, [live('c3a51f07'), live('0c4e7a19')]);
    assert.equal(found?.ok, true, found?.detail);
    assert.equal(await check(JOBS, []).then((c) => c?.ok), null, 'no live background session: it cannot tell');
  });

  it('fails, naming the session and what it lacks, when a Claude Code update drops tempo or inFlight', async () => {
    const jobs = scratch(null, 'jobs');
    mkdirSync(path.join(jobs, 'ab12cd34'));
    writeFileSync(path.join(jobs, 'ab12cd34', 'state.json'), JSON.stringify({ state: 'done', status: 'idle', running: ['local_bash'] }));
    const found = await check(jobs, [live('ab12cd34')]);
    assert.equal(found?.ok, false);
    assert.match(found?.detail ?? '', /ab12cd34 has no tempo, inFlight/);
    assert.match(found?.detail ?? '', /would show as working/);
  });
});

describe('a background session that still works', () => {
  it('stays working while its job file says it has not finished, a loop in the background or not', async () => {
    // The orchestrator waits on a loop of its own, but has not said it is done.
    const orchestrator = await view('0c4e7a19');
    assert.equal(orchestrator.activity, 'busy');
    assert.equal(orchestrator.inBackground ?? null, null);

    const job = (fields: Record<string, unknown>): JobState => parseJobState('c3a51f07', JSON.stringify({ state: 'done', tempo: 'idle', inFlight: { tasks: 1, kinds: ['local_bash'] }, ...fields }))!;
    const busy = listed('c3a51f07');
    assert.equal(sessionView(busy, NO_READING, null, job({ tempo: 'active' })).activity, 'busy', 'a new turn: the model is answering');
    assert.equal(sessionView(busy, NO_READING, null, job({ inFlight: { tasks: 0, kinds: [] } })).activity, 'busy', 'nothing runs in the background: claude agents is not contradicted');
    assert.equal(sessionView(busy, NO_READING, null, null).activity, 'busy', 'no job file');
    assert.deepEqual(finishedWithBackground('idle', job({})), ['local_bash'], 'state idle is over as well');
  });

  it('reads the job file only for a background session claude agents calls busy, or lists without a process', () => {
    assert.equal(jobFileMatters(listed('c3a51f07')), true);
    assert.equal(jobFileMatters(background({ status: 'idle', activity: 'idle' })), false, 'already idle');
    assert.equal(jobFileMatters(background({ status: 'idle', state: 'blocked', activity: 'waiting' })), true, 'at its input field: a reply that asks nothing, with a command still running, is not asked (asked-in-text.test.ts)');
    assert.equal(jobFileMatters(background({ status: 'waiting', state: 'blocked', waitingFor: 'permission prompt', activity: 'waiting' })), false, 'a dialog open: only a person answers it');
    assert.equal(jobFileMatters(background({ status: 'busy', activity: 'busy', live: false, pid: null })), true, 'stopped: a startup dialog is listed so (asked-in-text.test.ts)');
    assert.equal(jobFileMatters(background({ status: 'busy', activity: 'busy', live: false, pid: null, id: null })), false, 'stopped, with no id to find its file by');
    assert.equal(jobFileMatters({ ...listed('c3a51f07'), kind: 'interactive', id: null }), false, 'in a terminal: no job file');
  });
});

// The files under ~/.claude/jobs are "not a stable interface" (Claude Code's agent view docs); `claude
// agents --json` is the documented way to read a session's state. Only tempo and inFlight, which it
// lacks, still come from the job file.
describe('the state from claude agents --json, only tempo and inFlight from the job file', () => {
  const file = (fields: Record<string, unknown>) => parseJobState('c3a51f07', JSON.stringify({ tempo: 'idle', inFlight: { tasks: 1, kinds: ['local_bash'] }, ...fields }));

  it('tells a turn that is over from the state claude agents lists, even when the job file no longer has one', () => {
    const renamed = file({ phase: 'done' });
    assert.notEqual(renamed, null, 'a job file without state is still read for tempo and inFlight');
    const view = sessionView(listed('c3a51f07'), NO_READING, null, renamed);
    assert.equal(view.activity, 'idle');
    assert.equal(view.inBackground, 'a shell command');
  });

  it('keeps a session working when claude agents says working, whatever state its job file names', () => {
    const working = { ...listed('c3a51f07'), state: 'working' };
    assert.equal(sessionView(working, NO_READING, null, file({ state: 'done' })).activity, 'busy');
  });
});
