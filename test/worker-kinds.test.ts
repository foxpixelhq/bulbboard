// The kind of each session Bulbboard started (src/workerKinds.ts): kept at the start under the short id
// `claude --bg` printed, joined to the conversation at its first resume, found by the conversation after
// that, kept across a restart; and SessionControl tells it every start but a review's.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Room } from '../src/capacity.ts';
import { SessionControl, type StartInput } from '../src/control.ts';
import { appPaths } from '../src/paths.ts';
import type { Runner } from '../src/run.ts';
import { StartQueue } from '../src/startQueue.ts';
import { MAX_KINDS, WorkerKinds } from '../src/workerKinds.ts';
import { outwardHookOutput } from '../src/workerSettings.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

let dir = '';
before(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'worker-kinds-'));
});
after(() => rmSync(dir, { recursive: true, force: true }));

describe('the worker kinds', () => {
  it('keeps a kind under the start id, joins the conversation at the first resume, and finds it by that after', async () => {
    const file = path.join(dir, 'a.json');
    const kinds = await WorkerKinds.load(file);
    await kinds.record('ab000001', 'read-only');
    assert.equal(await kinds.kindOf({ id: 'ab000001', sessionId: 'conv-1' }), 'read-only');
    assert.equal(await kinds.kindOf({ id: 'ab000002', sessionId: 'conv-1' }), 'read-only', 'a new id, the same conversation');
    assert.equal(await kinds.kindOf({ id: 'zz000001', sessionId: 'conv-9' }), null, 'one Bulbboard never started');
    assert.equal(await kinds.kindOf({ id: null, sessionId: 'conv-1' }), 'read-only');
    const again = await WorkerKinds.load(file);
    assert.equal(await again.kindOf({ id: 'ab000009', sessionId: 'conv-1' }), 'read-only', 'kept across a restart');
  });

  it('does not let a start id that was joined to one conversation claim another', async () => {
    const kinds = await WorkerKinds.load(path.join(dir, 'b.json'));
    await kinds.record('ab000001', 'read-only');
    await kinds.kindOf({ id: 'ab000001', sessionId: 'conv-1' });
    assert.equal(await kinds.kindOf({ id: 'ab000001', sessionId: 'conv-2' }), null);
  });

  it('keeps worker, read-only and none, and takes a new start under the same id as the newer', async () => {
    const kinds = await WorkerKinds.load(path.join(dir, 'c.json'));
    await kinds.record('ab000001', 'worker');
    await kinds.record('ab000002', 'none');
    await kinds.record('ab000001', 'read-only');
    assert.equal(await kinds.kindOf({ id: 'ab000001', sessionId: 'c1' }), 'read-only');
    assert.equal(await kinds.kindOf({ id: 'ab000002', sessionId: 'c2' }), 'none');
  });

  it('starts empty from a missing or broken file, says why for a broken one, and skips bad entries', async () => {
    const problems: string[] = [];
    assert.equal(await (await WorkerKinds.load(path.join(dir, 'missing.json'), { problem: (m) => problems.push(m) })).kindOf({ id: 'x', sessionId: 'y' }), null);
    assert.equal(problems.length, 0);
    const broken = path.join(dir, 'broken.json');
    writeFileSync(broken, '{not json');
    await WorkerKinds.load(broken, { problem: (m) => problems.push(m) });
    assert.match(problems[0]!, /Could not read .*broken\.json.*fall back to their transcripts/);
    const mixed = path.join(dir, 'mixed.json');
    writeFileSync(mixed, JSON.stringify([{ id: '../x', sessionId: null, kind: 'worker', at: 1 }, { id: 'ab000001', sessionId: null, kind: 'admin', at: 1 }, { id: 'ab000002', sessionId: null, kind: 'read-only', at: 1 }]));
    const kinds = await WorkerKinds.load(mixed);
    assert.equal(await kinds.kindOf({ id: 'ab000001', sessionId: 'c1' }), null);
    assert.equal(await kinds.kindOf({ id: 'ab000002', sessionId: 'c2' }), 'read-only');
  });

  it(`keeps at most ${MAX_KINDS}, the newest`, async () => {
    const file = path.join(dir, 'many.json');
    // A store that is full already, newest first as it is kept: one start more has to push the oldest out.
    // (Recording MAX_KINDS + 1 starts one by one saved the whole growing list each time: seconds of work.)
    writeFileSync(file, JSON.stringify(Array.from({ length: MAX_KINDS }, (_, i) => ({ id: `id${MAX_KINDS - 1 - i}`, sessionId: null, kind: 'worker', at: MAX_KINDS - 1 - i }))));
    const kinds = await WorkerKinds.load(file, { write: async (f, text) => writeFileSync(f, text) });
    assert.equal(await kinds.kindOf({ id: 'id0', sessionId: 'c0' }), 'worker', 'the oldest is still there while the store holds no more than the most');
    await kinds.record(`id${MAX_KINDS}`, 'worker');
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as unknown[]).length, MAX_KINDS);
    assert.equal(await kinds.kindOf({ id: 'id0', sessionId: 'c0' }), null, 'the oldest went');
    assert.equal(await kinds.kindOf({ id: `id${MAX_KINDS}`, sessionId: 'cn' }), 'worker');
  });
});

describe("a worker's own branch", () => {
  it('is the first branch of its own seen for a worker, never main, master or the default, kept across a restart and never changed', async () => {
    const file = path.join(dir, 'pin.json');
    const kinds = await WorkerKinds.load(file);
    // An entry with no start record (its repo could not be read); then two started with the branches their repo had.
    await kinds.record('ab000003', 'worker');
    await kinds.record('ab000001', 'worker', { common: '/r/.git', branches: ['main', 'old'] });
    await kinds.record('ab000002', 'none', { common: '/r/.git', branches: ['main'] });
    const tree = (branch: string, common = '/r/.git') => ({ branch, common });
    const rows: Array<[session: { id: string | null; sessionId: string }, tree: { branch: string; common: string }, defaultBranch: string | null, kept: boolean]> = [
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('main'), null, false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('master'), null, false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('develop'), 'develop', false],
      // A branch the repo had at the start is never its own, nor one of another repo than the one it started in.
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('old'), 'main', false],
      // Without case, as git finds refs on a Mac: Main is main once main is packed.
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('Main'), null, false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('OLD'), 'main', false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('Develop'), 'develop', false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('t5', '/q/.git'), 'main', false],
      [{ id: 'ab000002', sessionId: 'conv-2' }, tree('x'), null, false],
      [{ id: 'zz000009', sessionId: 'conv-9' }, tree('x'), null, false],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('t1'), 'main', true],
      [{ id: 'ab000001', sessionId: 'conv-1' }, tree('other'), 'main', false],
      // No start record: no branch of its own, whatever the worktree.
      [{ id: 'ab000003', sessionId: 'conv-3' }, tree('old'), 'main', false],
      [{ id: 'ab000003', sessionId: 'conv-3' }, tree('t3'), 'main', false],
    ];
    for (const [session, t, base, kept] of rows) assert.equal(await kinds.pinBranch(session, t, base), kept, `${session.id} ${t.branch} ${t.common}`);
    // Only a plain ASCII name, and none another branch of the repo or another worker's own matches but for case.
    await kinds.record('ab000005', 'worker', { common: '/r/.git', branches: ['main'] });
    const five = { id: 'ab000005', sessionId: 'conv-5' };
    assert.equal(await kinds.pinBranch(five, tree('tſ1'), 'main'), false, 'not ASCII');
    assert.equal(await kinds.pinBranch(five, tree('Side'), 'main', () => ['main', 'side', 'Side']), false, 'a branch of the repo but for case');
    assert.equal(await kinds.pinBranch(five, tree('T1'), 'main', () => ['main', 'T1']), false, "another worker's own but for case");
    assert.equal(await kinds.pinBranch(five, tree('t5'), 'main', () => ['main', 't5']), true);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
    assert.deepEqual(
      saved.map((e) => [e.id, e.branch ?? null, e.repoAtStart ?? null, e.branchesAtStart ?? null]),
      [['ab000005', 't5', '/r/.git', ['main']], ['ab000002', null, null, null], ['ab000001', 't1', '/r/.git', ['main', 'old']], ['ab000003', null, null, null]],
      'a start with no brief keeps no repo',
    );
    // Kept across a restart: the next pin finds it there and leaves it, and the start record is read back.
    const again = await WorkerKinds.load(file);
    assert.equal(await again.pinBranch({ id: 'ab000001', sessionId: 'conv-1' }, tree('other'), null), false);
    assert.equal((JSON.parse(readFileSync(file, 'utf8')) as Array<{ id: string; branch?: string }>).find((e) => e.id === 'ab000001')?.branch, 't1');
    await again.record('ab000004', 'worker', { common: '/r/.git', branches: ['main', 'new'] });
    const reread = await WorkerKinds.load(file);
    assert.equal(await reread.pinBranch({ id: 'ab000004', sessionId: 'conv-4' }, tree('new'), 'main'), false, 'the start record survives a restart');
    // What origin named at the start (push-branch's binding), read back after a restart; a shape it does not know is dropped.
    const origin = { fetch: ['ada/demo'], push: ['ada/demo', null] };
    await reread.record('ab000006', 'worker', { common: '/r/.git', branches: ['main'], origin });
    assert.deepEqual((await WorkerKinds.load(file)).originNow({ id: 'ab000006', sessionId: 'conv-6' }), origin);
    assert.equal(reread.originNow({ id: 'ab000004', sessionId: 'conv-4' }), null, 'a start that kept no origin');
    await reread.record('ab000007', 'none', { common: '/r/.git', branches: ['main'], origin });
    assert.equal(reread.originNow({ id: 'ab000007', sessionId: 'conv-7' }), null, 'a session with no brief keeps none');
    const kept = JSON.parse(readFileSync(file, 'utf8')) as Array<Record<string, unknown>>;
    for (const bad of [{ fetch: ['ada/demo'] }, { fetch: ['not a repo'], push: [] }, { fetch: 'ada/demo', push: [] }, null]) {
      writeFileSync(file, JSON.stringify(kept.map((e) => (e.id === 'ab000006' ? { ...e, originAtStart: bad } : e))));
      assert.equal((await WorkerKinds.load(file)).originNow({ id: 'ab000006', sessionId: 'conv-6' }), null, JSON.stringify(bad));
    }
  });

  it('follows the worker through a queued wake and a model switch: the resumed session commits on its own branch', async (t) => {
    const root = realpathSync(scratch(t, 'worker-kinds-resume'));
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: 'ada@example.invalid', GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: 'ada@example.invalid' } });
    const repo = path.join(root, 'repo');
    const wt = path.join(root, 'wt');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-q', '-m', 'a');
    git(repo, 'worktree', 'add', '-q', '-b', 't1', wt);
    const common = realpathSync(path.join(repo, '.git'));
    // Bulbboard's data folder inside the scratch folder, never the real one.
    const env = { HOME: path.join(root, 'home'), BULBBOARD_HOME: path.join(root, 'bb-data'), CLAUDE_PID: '4242' };
    const kindsFile = path.join(appPaths(env).dir, 'worker-kinds.json');
    assert.ok(kindsFile.startsWith(root), 'the data folder is a scratch one');
    const kinds = await WorkerKinds.load(kindsFile);
    // The worker, started in its repo and seen on its worktree's branch.
    await kinds.record('aaaaaaa1', 'worker', { common, branches: ['main'], origin: { fetch: ['ada/demo'], push: ['ada/demo'] } });
    // The conversation joins the entry at a first resume, as it does in the server; the pin follows it.
    assert.equal(await kinds.kindOf({ id: 'aaaaaaa1', sessionId: 'conv-1' }), 'worker');
    assert.equal(await kinds.pinBranch({ id: 'aaaaaaa1', sessionId: 'conv-1' }, { branch: 't1', common }, 'main'), true);

    let next = 0;
    const room: { now: Room } = { now: { allowed: 0, summary: 'busy', limitedBy: 'load 11.0 on 12 cores' } };
    const stopped = [background({ id: 'aaaaaaa1', name: 'worker', cwd: wt, live: false, pid: null, activity: 'stopped', sessionId: 'conv-1' })];
    const control = new SessionControl({
      run: (async () => result({ stdout: `backgrounded · bbbbbbb${++next} · worker\n` })) as Runner,
      spawnPty: fakePtys().spawn,
      home: root,
      timeoutMs: 1000,
      maxBackground: () => 6,
      machineRoom: () => room.now,
      sessions: () => stopped,
      isReserved: () => false,
      afterChange: () => {},
      resumed: async (id, from) => void (await kinds.carry(from, id)),
    });
    const queue = await StartQueue.load({ file: path.join(root, 'start-queue.json'), control, sessions: () => stopped });
    // The guard as the woken worker's shell hook asks it: by the session id the hook input names and the job folder's id.
    const decision = (command: string, jobId: string, sessionId: string) => {
      mkdirSync(path.join(env.HOME, '.claude', 'sessions'), { recursive: true });
      writeFileSync(path.join(env.HOME, '.claude', 'sessions', `${env.CLAUDE_PID}.json`), JSON.stringify({ pid: 4242, sessionId, cwd: wt }));
      const out = outwardHookOutput({ tool_name: 'Bash', cwd: wt, session_id: sessionId, tool_input: { command } }, 'ask', { ...env, CLAUDE_JOB_DIR: path.join(root, 'jobs', jobId) });
      return out === '' ? null : (JSON.parse(out) as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput.permissionDecisionReason;
    };
    assert.equal(decision('git commit -q --allow-empty -m x', 'aaaaaaa1', 'conv-1'), null, 'before the wake');

    // The wake waits in the queue, then runs by itself when the Mac has room: a new id and a new conversation.
    assert.equal((await queue.wake(stopped[0]!, { by: null, fromPage: false })).ok, true);
    room.now = { allowed: 4, summary: 'roomy', limitedBy: null };
    assert.equal((await queue.drain())?.ok, true);
    assert.equal(decision('git commit -q --allow-empty -m x', 'bbbbbbb1', 'conv-2'), null, 'the woken worker commits on its own branch');
    assert.match(decision('git branch -f main HEAD', 'bbbbbbb1', 'conv-2') ?? '', /not this worker's own branch t1/, 'and only on it');
    const entry = (id: string) => (JSON.parse(readFileSync(kindsFile, 'utf8')) as Array<Record<string, unknown>>).find((e) => e.id === id);
    assert.deepEqual(entry('bbbbbbb1'), { id: 'bbbbbbb1', sessionId: null, kind: 'worker', at: entry('bbbbbbb1')!.at, branch: 't1', common, repoAtStart: common, branchesAtStart: ['main'], originAtStart: { fetch: ['ada/demo'], push: ['ada/demo'] } });
    assert.equal(entry('aaaaaaa1')?.branch, 't1', 'the stopped session keeps its own entry');

    // The woken session stops and is switched to another model: the entry follows once more, found by the id alone.
    stopped.push(background({ id: 'bbbbbbb1', name: 'worker', cwd: wt, live: false, pid: null, activity: 'stopped', sessionId: 'conv-2' }));
    assert.equal((await control.switchModel('bbbbbbb1', 'opus')).ok, true);
    assert.equal(entry('bbbbbbb2')?.branch, 't1');
    assert.equal(decision('git commit -q --allow-empty -m x', 'bbbbbbb2', 'conv-3'), null, 'a model switch too');
    // An id that has an entry already is never given a second one, and a session nobody started carries nothing.
    assert.equal(await kinds.carry({ id: 'aaaaaaa1', sessionId: 'conv-1' }, 'bbbbbbb1'), false);
    assert.equal((JSON.parse(readFileSync(kindsFile, 'utf8')) as unknown[]).filter((e) => (e as { id: string }).id === 'bbbbbbb1').length, 1);
    assert.equal(await kinds.carry({ id: 'zzzzzzz9', sessionId: 'conv-x' }, 'ccccccc9'), false);
    // A session Bulbboard never started gets no entry from a resume.
    stopped.push(background({ id: 'ccccccc1', name: 'other', cwd: wt, live: false, pid: null, activity: 'stopped', sessionId: 'conv-9' }));
    assert.equal((await control.wake('ccccccc1')).ok, true);
    assert.equal(entry('bbbbbbb3'), undefined);
  });
});

describe('SessionControl tells every start', () => {
  it('with its id and what it was started with, but not a review, which has its own settings', async () => {
    const told: Array<[string, StartInput, unknown]> = [];
    const ran: string[][] = [];
    let hold: string | null = null;
    const run: Runner = async (_c, args) => {
      ran.push(args);
      return result({ stdout: 'backgrounded · ab000001 · x\n' });
    };
    const repo = { common: '/code/app/.git', branches: ['main'] };
    const control = new SessionControl({
      run,
      spawnPty: (() => {
        throw new Error('no pty');
      }) as never,
      home: dir,
      timeoutMs: 1000,
      maxBackground: () => 5,
      sessions: () => [],
      isReserved: () => false,
      afterChange: () => {},
      beforeStart: async () => (hold ? { refused: hold } : { repo }),
      started: (id, input, found) => void told.push([id, input, found]),
    });
    const worker: StartInput = { cwd: '/code/app', name: 'w1', prompt: 'Look.', brief: '[Worker brief (read-only): …]' };
    assert.equal((await control.start(worker)).ok, true);
    assert.equal((await control.start({ cwd: '/reviews/r1', name: 'review-1', prompt: 'Review.', extraArgs: ['--settings', '/r/s.json'] })).ok, true);
    assert.deepEqual(told, [['ab000001', worker, repo]], 'what the start found in its repo is handed on');
    // A start held before it runs: nothing is run or told, and the reason goes back to whoever asked.
    hold = 'w2 was not started: held.';
    ran.length = 0;
    assert.deepEqual(await control.start({ ...worker, name: 'w2' }), { ok: false, code: 'forbidden', message: hold });
    assert.deepEqual([ran.length, told.length], [0, 1]);
  });
});
