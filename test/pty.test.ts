import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { spawnPty } from '../src/pty.ts';

// Every other test passes fake terminals. This one starts a real one, with no skip: a machine or CI
// runner where node-pty cannot start a process (for example "posix_spawnp failed" when its
// spawn-helper lost the execute bit, see src/ptyHelper.ts) fails here instead of passing.
describe('spawnPty with the real node-pty', () => {
  it('runs /bin/echo in a terminal, shows what it printed and reports how it ended', async () => {
    const pty = spawnPty('/bin/echo', ['ok'], { cwd: tmpdir(), cols: 80, rows: 24 });
    let output = '';
    let exitCode: number | null = null;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`/bin/echo in a terminal did not finish within 10 s (exit ${exitCode}, output ${JSON.stringify(output)})`)),
        10_000,
      );
      // The exit can come before the last output, so wait for both.
      const check = () => {
        if (exitCode === null || !output.includes('ok')) return;
        clearTimeout(timer);
        resolve();
      };
      pty.onData((data) => {
        output += data;
        check();
      });
      pty.onExit((exit) => {
        exitCode = exit.exitCode;
        check();
      });
    });
    assert.equal(exitCode, 0);
    assert.equal(output.trim(), 'ok');
    assert.ok(pty.pid > 0);
  });
});
