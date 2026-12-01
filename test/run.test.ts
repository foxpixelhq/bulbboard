import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run, runToFiles, stopAll } from '../src/run.ts';

describe('run', () => {
  it('says when it cut the output at its 10 MB limit, and not otherwise', async () => {
    const big = await run('head', ['-c', String(11 * 1024 * 1024), '/dev/zero'], { timeoutMs: 20_000 });
    assert.equal(big.code, 0);
    assert.equal(big.truncated, true);
    assert.ok(big.stdout.length < 11 * 1024 * 1024, 'what was kept is shorter than what was printed');

    const small = await run('printf', ['hi'], { timeoutMs: 20_000 });
    assert.equal(small.stdout, 'hi');
    assert.equal(small.truncated, false);
  });

  it('gives the command our environment minus session markers and API keys, or with replaceEnv only the environment it is given', async (t) => {
    process.env.BULBBOARD_RUN_TEST_SECRET = 'kept-in-ours';
    process.env.ANTHROPIC_API_KEY = 'never-passed-on';
    t.after(() => {
      delete process.env.BULBBOARD_RUN_TEST_SECRET;
      delete process.env.ANTHROPIC_API_KEY;
    });
    const show = ['-c', 'echo "secret=${BULBBOARD_RUN_TEST_SECRET-unset} key=${ANTHROPIC_API_KEY-unset} given=${GIVEN-unset}"'];
    const inherited = await run('/bin/sh', show, { timeoutMs: 20_000, env: { GIVEN: 'yes' } });
    assert.equal(inherited.stdout.trim(), 'secret=kept-in-ours key=unset given=yes');
    const replaced = await run('/bin/sh', show, { timeoutMs: 20_000, env: { GIVEN: 'yes' }, replaceEnv: true });
    assert.equal(replaced.stdout.trim(), 'secret=unset key=unset given=yes');
  });

  // npm starts processes of its own; one left behind holds the output pipe open, so a timeout that stopped
  // only the command itself would never return. Waited for with a limit of its own, so that case fails here
  // instead of hanging the file. The sleeps end by themselves soon after, whatever happens.
  it('stops what the command started when it times out', async () => {
    const limit = new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), 8000).unref());
    const result = await Promise.race([run('/bin/sh', ['-c', 'sleep 12 & sleep 12'], { timeoutMs: 300 }), limit]);
    if (result === 'still waiting') assert.fail('a process the command started still holds its output after the timeout');
    assert.equal(result.timedOut, true);
    assert.ok(result.durationMs < 8000, `returned after ${result.durationMs} ms`);
  });

  it('forgets a command that has finished: stopAll signals nothing for it', async (t) => {
    const done = await run('printf', ['hi'], { timeoutMs: 20_000 });
    assert.equal(done.code, 0);
    const signalled: unknown[][] = [];
    t.mock.method(process, 'kill', (...args: unknown[]) => {
      signalled.push(args);
      return true;
    });
    stopAll();
    assert.deepEqual(signalled, []);
  });
});

describe('runToFiles', () => {
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  it('writes the output to its files, and at its limit ends the whole process group, not only the command', async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-run-files-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const files = { stdout: path.join(dir, 'out.txt'), stderr: path.join(dir, 'err.txt') };
    const ok = await runToFiles('/bin/sh', ['-c', 'echo out; echo err >&2'], { env: process.env, timeoutMs: 20_000, ...files });
    assert.deepEqual([ok.code, ok.timedOut, readFileSync(files.stdout, 'utf8'), readFileSync(files.stderr, 'utf8')], [0, false, 'out\n', 'err\n']);

    // Polls for the state itself (the group's SIGTERM is sent before runToFiles returns), with a limit far below
    // the sleeps' own 60 s, so a sleep left running fails here instead of ending by itself.
    const gone = async (pid: number) => {
      const until = Date.now() + 10_000;
      while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 20));
      return !alive(pid);
    };
    const pids = path.join(dir, 'pids.txt');
    // The shell starts a sleep of its own and waits: at the limit both go, the sleep it started too.
    const ended = await runToFiles('/bin/sh', ['-c', `sleep 60 & echo $! > ${pids}; wait`], { env: process.env, timeoutMs: 300, ...files });
    assert.equal(ended.timedOut, true);
    assert.equal(await gone(Number(readFileSync(pids, 'utf8'))), true, 'at the limit, the sleep the command started is gone');
    // The shell ends by itself and leaves its sleep behind: the group goes with it.
    const left = await runToFiles('/bin/sh', ['-c', `sleep 60 & echo $! > ${pids}`], { env: process.env, timeoutMs: 20_000, ...files });
    assert.deepEqual([left.code, left.timedOut], [0, false]);
    assert.equal(await gone(Number(readFileSync(pids, 'utf8'))), true, 'after the command ended, what it started is gone too');
    assert.match((await runToFiles('/no/such/command', [], { env: process.env, timeoutMs: 1000, ...files })).spawnError ?? '', /ENOENT/);
  });
});
