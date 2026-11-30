// bulbboard heavy-run with real processes: the CLI, the lock files, the re-run with the session in its
// arguments and environment, a holder killed with SIGKILL, and a waiter whose session ends.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV_PREFIX } from '../src/brand.ts';
import { heavyRunOf } from '../src/leftovers.ts';
import { hungPids, hungProgram, manualTimers, running, scratch, waitFor } from './helpers.ts';
import { EXIT, heavyRunsNow } from '../src/heavyRun.ts';
import { heavyRunCli } from '../src/heavyRunCli.ts';

const BIN = fileURLToPath(new URL('../bin/bulbboard.mjs', import.meta.url));
const SESSION = 'heavy000-1111-4222-8333-444444444444';

/** Ends a process of this test, if it still runs: one after-hook that throws would leave the others' processes running. */
function end(pid: number | undefined): void {
  try {
    if (pid) process.kill(pid, 'SIGKILL');
  } catch {
    // Ended already.
  }
}

/** A process that only waits: it stands in for a session's claude process. */
function sleeper(t: { after(fn: () => void): void }): ChildProcess {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1 << 30)'], { stdio: 'ignore' });
  t.after(() => end(child.pid));
  return child;
}

/** The environment of a session of its own: nothing of the session these tests run in. */
function sessionEnv(home: string, claudeDir: string, claudePid: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const ours = (key: string) => key.startsWith('CLAUDE') || key.startsWith(ENV_PREFIX);
  for (const [key, value] of Object.entries(process.env)) if (!ours(key)) env[key] = value;
  return { ...env, BULBBOARD_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLAUDE_CODE_SESSION_ID: SESSION, CLAUDE_PID: String(claudePid) };
}

interface Run {
  child: ChildProcess;
  out: () => string;
  err: () => string;
  /** Resolves once stdout or stderr has shown `pattern`. */
  shows(pattern: RegExp): Promise<void>;
  exit: Promise<number | null>;
}

function heavyRun(t: { after(fn: () => void): void }, env: NodeJS.ProcessEnv, args: string[]): Run {
  const child = spawn(process.execPath, [BIN, 'heavy-run', ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  let err = '';
  const watchers: Array<{ pattern: RegExp; go: () => void }> = [];
  const check = () => {
    for (const w of [...watchers]) {
      if (w.pattern.test(out) || w.pattern.test(err)) {
        watchers.splice(watchers.indexOf(w), 1);
        w.go();
      }
    }
  };
  child.stdout!.on('data', (d: Buffer) => {
    out += d;
    check();
  });
  child.stderr!.on('data', (d: Buffer) => {
    err += d;
    check();
  });
  const exit = once(child, 'exit').then(([code]) => code as number | null);
  return {
    child,
    out: () => out,
    err: () => err,
    shows: (pattern) =>
      new Promise<void>((resolve, reject) => {
        watchers.push({ pattern, go: resolve });
        check();
        void exit.then((code) => reject(new Error(`exited ${code} before showing ${pattern}\nstdout: ${out}\nstderr: ${err}`)));
      }),
    exit,
  };
}

/** A command that prints its pid and waits until it is killed. */
const HOLD = (name: string) => ['--', process.execPath, '-e', `console.log('${name} runs ' + process.pid); setInterval(() => {}, 1 << 30)`];

describe('bulbboard heavy-run with real processes', { skip: process.platform !== 'darwin' && 'heavy-run needs macOS file locks' }, () => {
  it('queues across processes, frees the slot of a killed holder, ends a waiter of an ended session, and is known by both marks', async (t) => {
    const base = scratch(t, 'heavy-cli');
    const home = path.join(base, 'bulbboard');
    const claudeDir = path.join(base, 'claude');
    mkdirSync(home, { recursive: true });
    mkdirSync(path.join(claudeDir, 'sessions'), { recursive: true });
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ heavyRunSlots: 1 }));
    const claude = sleeper(t);
    const env = sessionEnv(home, claudeDir, claude.pid!);

    // A takes the one slot; B waits for it.
    const a = heavyRun(t, env, HOLD('A'));
    await a.shows(/A runs \d+/);
    const commandPid = Number(/A runs (\d+)/.exec(a.out())![1]);
    t.after(() => end(commandPid));

    // The same process ran itself again with the session in its arguments and environment.
    const command = execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(a.child.pid)], { encoding: 'utf8' }).trim();
    assert.match(command, new RegExp(`/bin/bulbboard\\.mjs heavy-run --session=${SESSION} -- `));
    const environment = execFileSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(a.child.pid)], { encoding: 'utf8' });
    assert.equal(heavyRunOf(command, environment.slice(command.length)), SESSION, 'the leftovers clean-up knows it');
    const commandEnvironment = execFileSync('ps', ['-E', '-ww', '-o', 'command=', '-p', String(commandPid)], { encoding: 'utf8' });
    assert.match(commandEnvironment, new RegExp(`\\bBULBBOARD_HEAVY_RUN_HELD=${a.child.pid}:1\\b`), 'the holder and its slot');
    assert.doesNotMatch(commandEnvironment, /\bBULBBOARD_HEAVY_RUN=/, 'the command is not taken for a waiter');

    const b = heavyRun(t, env, ['--', process.execPath, '-e', 'console.log("B runs"); process.exit(7)']);
    await b.shows(/heavy-run: waiting: the one slot is in use\./);
    assert.doesNotMatch(b.out(), /B runs/);

    // A's mark copied into a process that does not run under A skips nothing: it waits like any run.
    const forged = heavyRun(t, { ...env, BULBBOARD_HEAVY_RUN_HELD: `${a.child.pid}:1` }, ['--', process.execPath, '-e', 'console.log("forged runs")']);
    await forged.shows(/names no heavy run this one runs under[^]*waiting: the one slot is in use/);
    forged.child.kill('SIGKILL');
    await forged.exit;
    assert.doesNotMatch(forged.out(), /forged runs/);

    // kill -9 on A: the kernel frees its lock, and B runs, with its own exit code.
    a.child.kill('SIGKILL');
    await a.exit;
    assert.equal(await b.exit, 7);
    assert.match(b.out(), /B runs/);

    // A heavy-run inside a heavy run (a script that calls it again) runs at once: the one slot is the outer one's.
    // It stays in the process group of the outer command (the heavy-run it runs under leads that group), which the outer run ends as a whole.
    const inner = `const pgid = require('node:child_process').execFileSync('ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim(); console.log('inner runs ' + (pgid === String(process.ppid) ? 'in the outer group' : 'in a group of its own')); process.exit(3)`;
    const nested = heavyRun(t, env, ['--', process.execPath, BIN, 'heavy-run', '--', process.execPath, '-e', inner]);
    assert.equal(await nested.exit, 3);
    assert.match(nested.out(), /inner runs in the outer group/);
    assert.doesNotMatch(nested.err(), /waiting/);

    // C holds the slot again; D, of another session, waits until that session's claude process ends.
    const c = heavyRun(t, env, HOLD('C'));
    await c.shows(/C runs \d+/);
    t.after(() => end(Number(/C runs (\d+)/.exec(c.out())![1])));
    const other = sleeper(t);
    const d = heavyRun(t, { ...env, CLAUDE_PID: String(other.pid) }, ['--', process.execPath, '-e', 'console.log("D runs")']);
    await d.shows(/waiting: the one slot is in use/);
    other.kill('SIGKILL');
    assert.equal(await d.exit, 125);
    assert.match(d.err(), /nothing was run: the session that started it \(heavy000\) has ended\./);
    assert.doesNotMatch(d.out(), /D runs/);
  });

  it('ends a holder that hangs past Heavy-run time limit, with its whole process group, and the waiter behind it starts', async (t) => {
    const base = scratch(t, 'heavy-limit');
    const home = path.join(base, 'bulbboard');
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ heavyRunSlots: 1, heavyRunLimitMinutes: 5 }));
    // Outside any session and any heavy run: no session id to re-run with, no mark of a holder.
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, BULBBOARD_HOME: home };
    const pidFile = path.join(base, 'pids');
    const timers = manualTimers();
    const holderNotes: string[] = [];
    const waiterNotes: string[] = [];
    const holder = heavyRunCli(['--', process.execPath, '-e', hungProgram(pidFile)], BIN, env, { note: (line) => holderNotes.push(line), timer: timers.timer });
    const pids = await hungPids(pidFile);
    t.after(() => {
      for (const pid of [pids.command, pids.child]) if (running(pid)) end(pid);
    });
    await timers.armed(1);
    assert.equal(timers.timers[0]!.ms, 5 * 60_000, 'the limit is the setting, in minutes');
    const slots = path.join(home, 'heavy-run');
    assert.deepEqual(
      heavyRunsNow(slots).map(({ cwd, command }) => ({ cwd, command })),
      [{ cwd: process.cwd(), command: [process.execPath, '-e', hungProgram(pidFile)].join(' ').slice(0, 200) }],
      'its slot says who runs what where (a server running from this folder waits for it, src/restartBlockers.ts)',
    );

    const waiter = heavyRunCli(['--', process.execPath, '-e', 'process.exit(7)'], BIN, env, { note: (line) => waiterNotes.push(line), timer: timers.timer });
    await waitFor(() => waiterNotes.some((line) => /waiting: the one slot is in use/.test(line)), 'the waiter to wait for the slot');

    timers.fire(0);
    assert.equal(await holder, EXIT.timedOut);
    assert.equal(await waiter, 7, 'the slot is free: the waiter ran its command');
    await waitFor(() => !running(pids.command) && !running(pids.child), 'the holder group to end');
    assert.match(holderNotes.join('\n'), /ran past the time limit of 5 minutes[^]*slot is free/);
    assert.deepEqual(heavyRunsNow(slots), [], 'a slot let go of names nobody');
  });
});
