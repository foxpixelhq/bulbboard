import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { spawnFailure, spawnPty } from '../src/pty.ts';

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

  it('refuses a program that is not there before node-pty starts it, naming the PATH (and for claude the fix); a failed spawn blames spawn-helper only when the program is there', () => {
    const empty = { PATH: '/nonexistent-bulbboard-bin' };
    const refusals: Array<[string, () => unknown, RegExp]> = [
      ['claude off PATH', () => spawnPty('claude', [], { cwd: tmpdir(), cols: 80, rows: 24, env: empty }), /^claude is not on the PATH of Bulbboard's server \(\/nonexistent-bulbboard-bin\).*run bulbboard setup there/],
      ['another program off PATH', () => spawnPty('git', [], { cwd: tmpdir(), cols: 80, rows: 24, env: empty }), /^git is not on the PATH of Bulbboard's server \(\/nonexistent-bulbboard-bin\)$/],
      ['an absolute path that is gone', () => spawnPty('/nonexistent-bulbboard-bin/claude', [], { cwd: tmpdir(), cols: 80, rows: 24 }), /^\/nonexistent-bulbboard-bin\/claude was not found$/],
    ];
    for (const [what, start, message] of refusals) assert.throws(start, (err: Error) => message.test(err.message) && !err.message.includes('spawn-helper'), what);
    const failed = new Error('posix_spawnp failed.');
    assert.match(spawnFailure(failed, 'claude', empty).message, /^posix_spawnp failed\.: claude is not on the PATH/, 'the binary is missing: no spawn-helper hint');
    assert.match(spawnFailure(failed, '/bin/echo', process.env).message, /spawn-helper may not be executable/, 'the binary is there: spawn-helper it is');
  });
});
