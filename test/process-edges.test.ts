// Running commands and finding who listens on a port. Each case closes a gap that
// scripts/mutation-check.ts found in the tests of src/run.ts and src/launch.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { type AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import path from 'node:path';
import { describeFailure, mapLimit, run, spawnDaemon } from '../src/run.ts';
import { listenerProblem, openPage, bulbboardAnswers } from '../src/launch.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

const uid = process.getuid?.() ?? 0;

async function withEnv<T>(name: string, value: string, work: () => Promise<T>): Promise<T> {
  const before = process.env[name];
  process.env[name] = value;
  try {
    return await work();
  } finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
}

describe('run', () => {
  it('never hands an API key to the command, so it runs on the subscription', async () => {
    const out = await withEnv('ANTHROPIC_API_KEY', 'sk-ant-test', () =>
      run(process.execPath, ['-e', 'process.stdout.write(process.env.ANTHROPIC_API_KEY ?? "none")'], { timeoutMs: 10_000 }),
    );
    assert.equal(out.stdout, 'none');
  });

  // The timeout starts when the command is spawned, so on a loaded machine it can fire before the command has
  // even started its own child. Such an attempt proves nothing: retry with twice the time until the child exists.
  // startDelayMs simulates a slow start inside the command, instead of loading the machine.
  for (const startDelayMs of [0, 1500]) {
    it(`stops a command that outlives its timeout, at once and with its own children (start delay ${startDelayMs} ms)`, async () => {
      const pidFile = path.join(scratch(null, 'process'), 'grandchild.pid');
      const script = `const { spawn } = require('node:child_process');
        setTimeout(() => {
          const c = spawn('sleep', ['60'], { stdio: 'ignore' });
          require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
        }, ${startDelayMs});
        setTimeout(() => {}, 60000);`;
      let timeoutMs = 600;
      let out = await run(process.execPath, ['-e', script], { timeoutMs });
      for (let attempt = 0; attempt < 6 && !existsSync(pidFile); attempt++) {
        timeoutMs *= 2;
        out = await run(process.execPath, ['-e', script], { timeoutMs });
      }
      assert.ok(existsSync(pidFile), 'the command started its child before a timeout of ' + timeoutMs + ' ms');
      assert.equal(out.timedOut, true);
      // The group gets SIGTERM at the timeout and SIGKILL 2 s later: finishing sooner means the first one worked.
      assert.ok(out.durationMs < timeoutMs + 1800, `stopped by the timeout, not by the later SIGKILL (${out.durationMs} ms)`);
      const grandchild = Number(readFileSync(pidFile, 'utf8'));
      const gone = () => {
        try {
          process.kill(grandchild, 0);
          return false;
        } catch {
          return true;
        }
      };
      const deadline = Date.now() + 10_000;
      while (!gone() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
      assert.ok(gone(), 'the child of the command is gone too');
    });
  }
});

describe('spawnDaemon', () => {
  it('never hands an API key to the process', async () => {
    const file = path.join(scratch(null, 'process'), 'seen');
    const daemon = await withEnv('ANTHROPIC_API_KEY', 'sk-ant-test', async () => {
      const d = spawnDaemon(process.execPath, ['-e', `require('node:fs').writeFileSync(${JSON.stringify(file)}, process.env.ANTHROPIC_API_KEY ?? 'none')`]);
      await d.exited;
      return d;
    });
    assert.equal(readFileSync(file, 'utf8'), 'none');
    assert.equal(daemon.pid === null, false);
  });
});

describe('describeFailure', () => {
  const failed = (extra: Partial<ReturnType<typeof result>>) => result({ code: 2, ...extra });

  it('prefers the first line of stderr over stdout', () => {
    assert.equal(describeFailure('npm', failed({ stdout: 'out line\n', stderr: '\nerr line\n' }), 1000), 'npm exited with code 2: err line');
    assert.equal(describeFailure('npm', failed({ stdout: 'out line\n' }), 1000), 'npm exited with code 2: out line');
  });

  it('cuts a long line at 300 characters', () => {
    const message = describeFailure('npm', failed({ stderr: 'x'.repeat(400) }), 1000);
    assert.ok(message.endsWith(`: ${'x'.repeat(300)}`));
  });
});

describe('mapLimit', () => {
  it('runs no more at once than the limit, and returns the results in order', async () => {
    let running = 0;
    let most = 0;
    const out = await mapLimit([30, 5, 20, 1, 10], 2, async (ms) => {
      running++;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, ms));
      running--;
      return ms * 2;
    });
    assert.deepEqual(out, [60, 10, 40, 2, 20]);
    assert.equal(most, 2);
  });
});

describe('openPage', () => {
  it('writes a redirect page that sends no referrer and escapes the link', async () => {
    const dir = scratch(null, 'process');
    const runner: Runner = async (_command, args) => result({ stdout: args.includes('-l') ? '/Applications/Safari.app\n' : '' });
    assert.equal(await openPage('http://127.0.0.1:4747/#token="a&b<c>"', dir, runner, 'darwin'), null);
    const page = readFileSync(path.join(dir, 'open.html'), 'utf8');
    assert.match(page, /<meta name="referrer" content="no-referrer">/);
    assert.ok(page.includes('token=&quot;a&amp;b&lt;c&gt;&quot;'), page);
    assert.ok(!page.includes('<c>'));
  });
});

describe('listenerProblem', () => {
  it('does not take a failed lsof for a listener of yours, even when it printed your uid', async () => {
    const failed: Runner = async () => result({ code: 1, stdout: `u${uid}\n` });
    assert.match((await listenerProblem(4747, failed, 1000)) ?? '', /^Nothing of yours listens/);
  });
});

describe('bulbboardAnswers over HTTP', () => {
  const yours: Runner = async () => result({ stdout: `p1\nu${uid}\n` });
  const serve = async (status: number, body: unknown) => {
    const server = createServer((_req, res) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return { port: (server.address() as AddressInfo).port, close: () => new Promise((resolve) => server.close(resolve)) };
  };

  it('says no to an error status that carries a session list, and to a JSON object without one', async () => {
    const refused = await serve(401, { sessions: [] });
    const unrelated = await serve(200, { hello: 'world' });
    try {
      assert.equal(await bulbboardAnswers(refused.port, 'tok', { run: yours, timeoutMs: 2000, ownerTimeoutMs: 2000 }), false);
      assert.equal(await bulbboardAnswers(unrelated.port, 'tok', { run: yours, timeoutMs: 2000, ownerTimeoutMs: 2000 }), false);
    } finally {
      await refused.close();
      await unrelated.close();
    }
  });
});
