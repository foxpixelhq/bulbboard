// Claude Code starts its background service with the first `claude --bg` or `claude agents` that finds it
// down, and that first call can take up to 45 s (anthropics/claude-code#80093; since 2.1.246 Claude Code
// waits up to about two minutes for a service that is alive but slow). Bulbboard's short limits (20 s
// for claude agents) made such a first call look failed. The first call gets the long limit; once one
// call reached the service, the short ones apply again.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runCheckup } from '../src/checkup.ts';
import { SessionControl } from '../src/control.ts';
import type { Runner } from '../src/run.ts';
import { BackgroundService, fetchSessions } from '../src/sources/claude.ts';
import { TIMING } from '../src/timing.ts';
import { fakePtys, result } from './helpers.ts';

const COLD = 45_000;

function recorder(answers: Array<ReturnType<typeof result>> = []) {
  const calls: Array<{ args: string[]; timeoutMs: number }> = [];
  const run: Runner = async (_command, args, options) => {
    calls.push({ args, timeoutMs: options.timeoutMs });
    return answers.shift() ?? result({ stdout: args[0] === 'agents' ? '[]' : 'backgrounded · 0cc8dae3 · app\n' });
  };
  return { run, calls };
}

describe('the first call that may start Claude Code’s background service', () => {
  it('claude agents: the first call waits out a 45 s service start, later ones keep the short limit', async () => {
    const { run, calls } = recorder([result({ stdout: '[]' }), result({ stdout: '[]' }), result({ code: null, timedOut: true }), result({ stdout: '[]' })]);
    const service = new BackgroundService();
    await fetchSessions(run, TIMING.timeout.claudeMs, { service });
    await fetchSessions(run, TIMING.timeout.claudeMs, { service });
    await assert.rejects(fetchSessions(run, TIMING.timeout.claudeMs, { service }), /did not finish within 20 s/, 'the short limit is the one a timeout names');
    await fetchSessions(run, TIMING.timeout.claudeMs, { service });
    const limits = calls.map((c) => c.timeoutMs);
    assert.ok(limits[0]! > COLD, `first call: ${limits[0]} ms`);
    assert.equal(limits[1], TIMING.timeout.claudeMs, 'once the service answered');
    assert.equal(limits[2], TIMING.timeout.claudeMs);
    assert.ok(limits[3]! > COLD, 'after a call that did not reach it, the next may have to start it again');
  });

  it('claude --bg: the first start waits out a slow service start, later starts keep the short limit', async () => {
    const { run, calls } = recorder();
    const service = new BackgroundService();
    const control = new SessionControl({
      run,
      spawnPty: fakePtys().spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 4,
      sessions: () => [],
      isReserved: () => false,
      afterChange: () => {},
      service,
    });
    assert.equal((await control.start({ cwd: '/code/app', name: 'app', prompt: null })).ok, true);
    assert.equal((await control.start({ cwd: '/code/app', name: 'app-2', prompt: null })).ok, true);
    assert.ok(calls[0]!.timeoutMs > COLD, `first start: ${calls[0]!.timeoutMs} ms`);
    assert.equal(calls[1]!.timeoutMs, 1000);
  });

  it('the checkup’s claude agents shares the patience: cold, it waits out the service start', async () => {
    const { run, calls } = recorder();
    await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null, service: new BackgroundService() });
    const agents = calls.find((c) => c.args[0] === 'agents')!;
    assert.ok(agents.timeoutMs > COLD, `${agents.timeoutMs} ms`);
    assert.equal(calls.find((c) => c.args[0] === '--version')!.timeoutMs, 1000, 'calls that never start the service keep the short limit');
  });
});
