import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { type Server, createServer as createHttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listenerGuard, listenerProblem, lsofPath, openPage, ownListener, shouldOpen, bulbboardAnswers, whenAlreadyRunning } from '../src/launch.ts';
import { type RunResult, type Runner, run } from '../src/run.ts';
import { createServer } from '../src/server.ts';
import type { DashboardState } from '../src/state.ts';
import { noSessions, result, scratch, SERVER_MODULES } from './helpers.ts';

const MAIN = fileURLToPath(new URL('../src/main.ts', import.meta.url));
/** Preload that writes down the commands main.ts runs and opens nothing (see the file). */
const FAKE_OPEN = fileURLToPath(new URL('./fixtures/fake-open.mjs', import.meta.url));
const SLOW_LSOF = fileURLToPath(new URL('./fixtures/slow-lsof.mjs', import.meta.url));
const TOKEN = 'test-token-0123456789';
/**
 * The limit for a real lsof or a real request. It only ends a hang: lsof takes seconds on a Mac under heavy load
 * (three test:diff suites at once), and a test that passes at once never waits for it.
 */
const REAL_LIMIT_MS = 30_000;
const probe = { run, timeoutMs: REAL_LIMIT_MS, ownerTimeoutMs: REAL_LIMIT_MS };
/** The tests with a fake lsof are about macOS's answers: they pin the OS, so a Linux machine asks no ss and reads no /proc (docs/testing.md, On Linux). */
const MAC = { os: 'darwin' } as const;

/** A running Bulbboard as far as the port goes: the real server, nothing behind it. */
const bulbboard = createServer({
  token: TOKEN,
  publicDir: fileURLToPath(new URL('../public', import.meta.url)),
  ...SERVER_MODULES,
  getState: () => ({ generatedAt: 1 }) as unknown as DashboardState,
  getSessions: noSessions,
  operator: () => 'Ada',
  refresh: () => true,
  actions: {},
  connectTerminal: () => false,
});
let requests = 0;
bulbboard.on('request', () => {
  requests++;
});
/** Something else on a port: answers every request with 200 and a page. */
const other = createHttpServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' }).end('<h1>Not Bulbboard</h1>');
});

const listen = (server: Server) =>
  new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port)));
let bulbboardPort = 0;
let otherPort = 0;

before(async () => {
  bulbboardPort = await listen(bulbboard);
  otherPort = await listen(other);
});
after(() => {
  bulbboard.closeAllConnections();
  bulbboard.close();
  other.close();
});

const scratchHome = () => scratch(null, 'launch');

/**
 * Runs src/main.ts against a scratch home with this port, as npm start would but without a terminal.
 * `node` goes before main.ts, `args` after it, and `env` on top of its environment.
 */
function start(
  port: number,
  home = scratchHome(),
  { node = [], args = [], env = {} }: { node?: string[]; args?: string[]; env?: Record<string, string> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [...node, MAIN, ...args],
      {
        env: {
          PATH: process.env.PATH ?? '',
          HOME: home,
          BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'),
          BULBBOARD_PORT: String(port),
          BULBBOARD_TOKEN: TOKEN,
          ...env,
        },
        timeout: 30_000,
      },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, stdout, stderr }),
    );
  });
}

describe('shouldOpen', () => {
  it('opens on a first start from a terminal, and otherwise only with --open', () => {
    const argv = ['node', 'src/main.ts'];
    assert.equal(shouldOpen({ argv, firstStart: true, terminal: true }), true);
    assert.equal(shouldOpen({ argv, firstStart: false, terminal: true }), false, 'a later start stays put');
    assert.equal(shouldOpen({ argv, firstStart: true, terminal: false }), false, 'the Mac app and the login item have no terminal');
    assert.equal(shouldOpen({ argv: [...argv, '--open'], firstStart: false, terminal: true }), true);
    assert.equal(shouldOpen({ argv: [...argv, '--open'], firstStart: false, terminal: false }), true);
  });
});

describe('whenAlreadyRunning', () => {
  const argv = ['node', 'src/main.ts'];

  it('succeeds for a person at a terminal, and fails for the login item so launchd starts it again', () => {
    assert.deepEqual(whenAlreadyRunning({ argv, terminal: true }), { exitCode: 0, open: false });
    assert.deepEqual(whenAlreadyRunning({ argv, terminal: false }), { exitCode: 1, open: false });
  });

  it('opens the running one with --open', () => {
    assert.deepEqual(whenAlreadyRunning({ argv: [...argv, '--open'], terminal: true }), { exitCode: 0, open: true });
    assert.deepEqual(whenAlreadyRunning({ argv: [...argv, '--open'], terminal: false }), { exitCode: 1, open: true });
  });
});

describe('bulbboardAnswers', () => {
  it('says yes only for a Bulbboard that takes this token', async () => {
    assert.equal(await bulbboardAnswers(bulbboardPort, TOKEN, probe), true);
    assert.equal(await bulbboardAnswers(bulbboardPort, 'another-token-0123456789', probe), false, 'its link would not work');
    assert.equal(await bulbboardAnswers(otherPort, TOKEN, probe), false, 'a 200 that is not Bulbboard');
  });

  it('says no when nothing answers', async () => {
    const closed = createHttpServer();
    const port = await listen(closed);
    await new Promise((resolve) => closed.close(resolve));
    assert.equal(await bulbboardAnswers(port, TOKEN, probe), false);
  });

  it('never sends the token to a port another user holds', async () => {
    assert.equal(await ownListener(bulbboardPort, run, REAL_LIMIT_MS), true, 'this test listens as you');
    const ipv6 = createHttpServer();
    const ipv6Port = await new Promise<number>((resolve) => ipv6.listen(0, '::1', () => resolve((ipv6.address() as AddressInfo).port)));
    const onIpv6 = await ownListener(ipv6Port, run, REAL_LIMIT_MS);
    await new Promise((resolve) => ipv6.close(resolve));
    assert.equal(onIpv6, false, 'yours on ::1 says nothing about who holds 127.0.0.1');
    const seenAsRoot: Runner = async () => result({ stdout: `p4242\nu${(process.getuid?.() ?? 0) + 1}\nf14\n` });
    const hidden: Runner = async () => result({ code: 1 });
    const before = requests;
    assert.equal(await bulbboardAnswers(bulbboardPort, TOKEN, { run: seenAsRoot, timeoutMs: 2_000, ownerTimeoutMs: 2_000 }), false);
    assert.equal(await bulbboardAnswers(bulbboardPort, TOKEN, { run: hidden, timeoutMs: 2_000, ownerTimeoutMs: 2_000 }), false, 'lsof lists only your own');
    assert.equal(requests, before, 'no request reached the port');
  });
});

describe('listenerGuard', () => {
  it('runs lsof once until it is told to forget, and remembers a refusal as well', async () => {
    let runs = 0;
    const yours: Runner = async () => {
      runs++;
      return result({ stdout: `p4242\nu${process.getuid?.()}\nf14\n` });
    };
    const guard = listenerGuard(4747, yours, 2_000);
    assert.equal(await guard.problem(), null);
    assert.equal(await guard.problem(), null);
    assert.equal(runs, 1, 'one check for the whole command');
    guard.forget();
    assert.equal(await guard.problem(), null);
    assert.equal(runs, 2, 'asked again after forget');

    let hiddenRuns = 0;
    const hidden: Runner = async () => {
      hiddenRuns++;
      return result({ code: 1 });
    };
    const refused = listenerGuard(4747, hidden, 2_000);
    assert.match((await refused.problem()) ?? '', /^Nothing of yours listens on 127\.0\.0\.1:4747/);
    assert.match((await refused.problem()) ?? '', /^Nothing of yours/);
    assert.equal(hiddenRuns, 1);
  });
});

describe('listenerProblem', () => {
  it('says nothing when a listener of yours holds the port', async () => {
    assert.equal(await listenerProblem(bulbboardPort, run, REAL_LIMIT_MS), null);
  });

  it('says why the token is not sent: nothing of yours there, or lsof could not tell', async () => {
    const hidden: Runner = async () => result({ code: 1 });
    assert.equal(
      await listenerProblem(4747, hidden, 2_000, undefined, undefined, MAC),
      'Nothing of yours listens on 127.0.0.1:4747 (is Bulbboard running?), so the token was not sent there.',
    );
    const seenAsRoot: Runner = async () => result({ stdout: `p4242\nu${(process.getuid?.() ?? 0) + 1}\nf14\n` });
    assert.match((await listenerProblem(4747, seenAsRoot, 2_000, undefined, undefined, MAC)) ?? '', /^Nothing of yours listens/);
    const missing: Runner = async () => result({ code: null, spawnError: 'spawn /usr/sbin/lsof ENOENT' });
    assert.equal(
      await listenerProblem(4747, missing, 2_000, undefined, undefined, MAC),
      'Could not check who listens on port 4747 (lsof could not start: spawn /usr/sbin/lsof ENOENT), so the token was not sent.',
    );
  });

  /** A runner that answers with `answers` in turn and writes down when each run began. */
  function lsofAnswers(...answers: RunResult[]) {
    const at: number[] = [];
    const runner: Runner = async () => {
      at.push(Date.now());
      return answers.shift() ?? result({ code: 1 });
    };
    return { runner, at };
  }
  const slow = () => result({ code: null, timedOut: true });
  const yours = () => result({ stdout: `p4242\nu${process.getuid?.()}\nf14\n` });

  it('asks lsof once more after a short pause when it did not finish, and takes a yes from the second answer', async () => {
    const { runner, at } = lsofAnswers(slow(), yours());
    assert.equal(await listenerProblem(4747, runner, 2_000, 50, undefined, MAC), null);
    assert.equal(at.length, 2);
    assert.ok(at[1]! - at[0]! >= 45, `paused ${at[1]! - at[0]!} ms between the two`);
  });

  it('says the Mac is under load when lsof did not finish twice, and the token is not sent', async () => {
    const { runner, at } = lsofAnswers(slow(), slow());
    const problem = (await listenerProblem(4747, runner, 2_000, 0, undefined, MAC)) ?? '';
    assert.equal(at.length, 2, 'one retry, no more');
    assert.match(problem, /^Could not check who listens on port 4747: lsof did not finish within 2 s, twice\. /);
    assert.match(problem, / The Mac is likely under heavy load \(load average \d+\.\d on \d+ cores\); try again when it eases\. /);
    assert.match(problem, /so the token was not sent\.$/);
  });

  it('does not ask again when lsof could not start, or answered no', async () => {
    const missing = lsofAnswers(result({ code: null, spawnError: 'spawn /usr/sbin/lsof ENOENT' }), yours());
    assert.match((await listenerProblem(4747, missing.runner, 2_000, 0, undefined, MAC)) ?? '', /^Could not check who listens on port 4747 \(lsof could not start/);
    assert.equal(missing.at.length, 1);
    const nobody = lsofAnswers(result({ code: 1 }), yours());
    assert.match((await listenerProblem(4747, nobody.runner, 2_000, 0, undefined, MAC)) ?? '', /^Nothing of yours listens/);
    assert.equal(nobody.at.length, 1);
  });

  it('says no when the second lsof does not finish either or names someone else', async () => {
    const other = lsofAnswers(slow(), result({ stdout: `p4242\nu${(process.getuid?.() ?? 0) + 1}\nf14\n` }));
    assert.match((await listenerProblem(4747, other.runner, 2_000, 0, undefined, MAC)) ?? '', /^Nothing of yours listens/);
  });
});

describe('where lsof lives', () => {
  // Made in before(), not while the file loads: a file that fails to load (CI without Chrome stops it
  // further down) ends without an 'exit' event, so scratch() could not remove it.
  let lsofDir = '';
  let bin = '';
  let missing = '';
  before(() => {
    lsofDir = scratch(null, 'lsof');
    bin = path.join(lsofDir, 'bin');
    mkdirSync(bin);
    writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\n');
    chmodSync(path.join(bin, 'lsof'), 0o755);
    missing = path.join(lsofDir, 'no-such', 'lsof');
  });

  it('is found on PATH when it is not in /usr/sbin', () => {
    assert.equal(lsofPath({ PATH: `/nowhere:${bin}` }, missing), path.join(bin, 'lsof'));
  });

  it('is /usr/sbin/lsof when that exists, whatever PATH holds', () => {
    const fixed = path.join(bin, 'lsof');
    assert.equal(lsofPath({ PATH: '/nowhere' }, fixed), fixed);
    assert.equal(lsofPath({ PATH: `${path.join(lsofDir, 'other')}:${bin}` }, fixed), fixed);
  });

  it('is nothing when neither has it, or a file there cannot run', () => {
    assert.equal(lsofPath({ PATH: '/nowhere' }, missing), null);
    writeFileSync(path.join(lsofDir, 'lsof'), 'not executable');
    chmodSync(path.join(lsofDir, 'lsof'), 0o644);
    assert.equal(lsofPath({ PATH: lsofDir }, missing), null);
  });

  it('runs the lsof that was found, and without one says where it looked and that the token was not sent', async () => {
    const commands: string[] = [];
    const runner: Runner = async (command) => {
      commands.push(command);
      return result({ stdout: `p4242\nu${process.getuid?.()}\nf14\n` });
    };
    assert.equal(await listenerProblem(4747, runner, 2_000, 0, '/opt/tools/lsof', MAC), null);
    assert.deepEqual(commands, ['/opt/tools/lsof']);

    const none = (await listenerProblem(4747, runner, 2_000, 0, null, MAC)) ?? '';
    assert.equal(commands.length, 1, 'nothing was run');
    assert.match(none, /^Could not check who listens on port 4747: lsof was not found/);
    assert.match(none, /\/usr\/sbin\/lsof/);
    assert.match(none, /PATH/);
    assert.match(none, /so the token was not sent\.$/);
  });
});

describe('npm start on a port in use', () => {
  it('points at the Bulbboard already there, keeps the token out of the log, and without a terminal exits 1', async () => {
    // lsof as under heavy load, where one took seconds: still the Bulbboard already there, not "Port in use".
    const { code, stdout, stderr } = await start(bulbboardPort, undefined, { node: ['--import', SLOW_LSOF], env: { BULBBOARD_TEST_LSOF_LATE_MS: '3000' } });
    assert.equal(code, 1, 'as the login item, which launchd restarts only after a failed exit');
    assert.match(stdout, new RegExp(`already running on port ${bulbboardPort}`), stderr);
    assert.ok(!stdout.includes('#token='), "no terminal means a log (the login item's, the Mac app's): no link there");
    assert.match(stdout, /bulbboard url prints the link/);
  });

  it('keeps the change-the-port message and exit 1 when something else holds it', async () => {
    const { code, stdout, stderr } = await start(otherPort);
    assert.equal(code, 1);
    assert.match(stderr, new RegExp(`Port ${otherPort} is already in use\\. Change "port" in .*settings\\.json or set BULBBOARD_PORT\\.`));
    assert.ok(!stdout.includes('#token='), 'no link to a server that is not Bulbboard');
  });

  it("leaves the running orchestrator's CLAUDE.md as it is", async () => {
    for (const port of [bulbboardPort, otherPort]) {
      const home = scratchHome();
      const folder = path.join(home, '.config', 'bulbboard', 'orchestrator');
      mkdirSync(folder, { recursive: true });
      const written = 'Written by the Bulbboard that holds the port, with its own CLI path.\n';
      writeFileSync(path.join(folder, 'CLAUDE.md'), written);

      const { code } = await start(port, home);
      assert.equal(code, 1);
      assert.equal(readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8'), written, `port ${port}: the file is not rewritten`);
      assert.deepEqual(readdirSync(folder), ['CLAUDE.md'], `port ${port}: nothing written beside it`);
    }
  });
});

describe('openPage', () => {
  const SAFARI = '/Applications/Safari.app';

  /** A runner that records what it was asked to run, names Safari as the app for http links, and opens nothing. */
  function recorder(answers: { browser?: RunResult; open?: RunResult } = {}) {
    const calls: Array<{ command: string; args: string[] }> = [];
    const runner: Runner = async (command, args) => {
      calls.push({ command, args });
      if (command === '/usr/bin/osascript') return answers.browser ?? result({ stdout: `${SAFARI}\n` });
      return answers.open ?? result({});
    };
    return { calls, runner };
  }

  it('hands the app for http links a private redirect page, never the token', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
    try {
      const { calls, runner } = recorder();
      const url = `http://127.0.0.1:4747/#token=${TOKEN}`;
      assert.equal(await openPage(url, dir, runner, 'darwin'), null);

      const file = path.join(dir, 'open.html');
      assert.equal(calls.length, 2);
      assert.equal(calls[0]!.command, '/usr/bin/osascript');
      assert.deepEqual(calls[0]!.args.slice(0, 3), ['-l', 'JavaScript', '-e']);
      assert.match(calls[0]!.args[3]!, /URLForApplicationToOpenURL\(\$\.NSURL\.URLWithString\('http:\/\/127\.0\.0\.1\/'\)\)/);
      assert.deepEqual(
        calls[1],
        { command: '/usr/bin/open', args: ['-a', SAFARI, file] },
        'by full path, so PATH picks no other open; -a, so an editor that opens .html files never gets it',
      );
      assert.ok(!JSON.stringify(calls).includes(TOKEN), 'other accounts can read process arguments with ps');
      assert.equal((await stat(file)).mode & 0o777, 0o600, 'as private as the token file beside it');
      // The same link with a mark (not secret) before the #: the server removes this file when the page loads with it.
      assert.match(
        await readFile(file, 'utf8'),
        new RegExp(`<meta http-equiv="refresh" content="0; url=${url.replace('/#', '/\\?open=[0-9a-f]{32}#')}">`),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('opens nothing when it cannot tell which app opens http links', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
    try {
      const failed = recorder({ browser: result({ code: 1, stderr: 'execution error: Error: TypeError: undefined is not an object\n' }) });
      const problem = await openPage(`http://127.0.0.1:4747/#token=${TOKEN}`, dir, failed.runner, 'darwin');
      assert.match(problem ?? '', /^Asking which app opens http links exited with code 1: execution error/);
      assert.deepEqual(failed.calls.map((c) => c.command), ['/usr/bin/osascript'], 'not open: it would pick the app for .html files');

      const none = recorder({ browser: result({ stdout: '\n' }) });
      assert.equal(await openPage(`http://127.0.0.1:4747/#token=${TOKEN}`, dir, none.runner, 'darwin'), 'No app is set to open http links.');
      assert.deepEqual(none.calls.map((c) => c.command), ['/usr/bin/osascript']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('finds the app for http links on this Mac without a prompt, opening nothing', { skip: process.platform === 'darwin' ? false : 'macOS only' }, async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
    try {
      const opened: string[][] = [];
      // The real query runs (LaunchServices only, no Apple Event, so no Automation prompt); open does not.
      const runner: Runner = async (command, args, options) => {
        if (command !== '/usr/bin/open') return run(command, args, { ...options, timeoutMs: 10_000 });
        opened.push(args);
        return result({});
      };
      assert.equal(await openPage(`http://127.0.0.1:4747/#token=${TOKEN}`, dir, runner, 'darwin'), null);
      assert.equal(opened.length, 1);
      assert.equal(opened[0]![0], '-a');
      assert.match(opened[0]![1]!, /\.app$/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  for (const os of ['win32', 'freebsd'] as const) {
    it(`${os}: runs nothing, and says to open the printed link; the redirect page is written and private all the same`, async () => {
      const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
      try {
        const { calls, runner } = recorder();
        const problem = await openPage(`http://127.0.0.1:4747/#token=${TOKEN}`, dir, runner, os);
        assert.match(problem ?? '', /cannot open a browser on .* yet\. Open the link Bulbboard printed/);
        assert.ok(!problem?.includes(TOKEN));
        assert.deepEqual(calls, [], 'no osascript, open or xdg-open');
        assert.match(await readFile(path.join(dir, 'open.html'), 'utf8'), /127\.0\.0\.1:4747\/\?open=[0-9a-f]{32}#token=/);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
  }

  it('escapes the link for HTML', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
    try {
      await openPage('http://x/"><script>alert(1)</script>&', dir, recorder().runner, 'darwin');
      const html = await readFile(path.join(dir, 'open.html'), 'utf8');
      assert.ok(!html.includes('<script>'));
      assert.ok(html.includes('http://x/&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;'));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('says why when open fails, without the token', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-open-'));
    try {
      const { runner } = recorder({ open: result({ code: 1, stderr: 'LSOpenURLsWithRole() failed with error -10814\n' }) });
      const problem = await openPage(`http://127.0.0.1:4747/#token=${TOKEN}`, dir, runner, 'darwin');
      assert.match(problem ?? '', /exited with code 1: LSOpenURLsWithRole\(\) failed/);
      assert.ok(!problem?.includes(TOKEN));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('is the only way Bulbboard opens the page', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const sources = [
      ...(await readdir(path.join(root, 'src'), { recursive: true })).filter((f) => f.endsWith('.ts')).map((f) => path.join('src', f)),
      ...(await readdir(path.join(root, 'bin'))).filter((f) => f.endsWith('.mjs')).map((f) => path.join('bin', f)),
    ];
    const runsOpen = /['"`](?:\/usr\/bin\/)?open['"`]\s*,/;
    const offenders: string[] = [];
    for (const file of sources) {
      // openPage writes the redirect file and hands only that to the platform's opener (src/platform/).
      if (file === path.join('src', 'launch.ts') || file.startsWith(path.join('src', 'platform') + path.sep)) continue;
      if (runsOpen.test(await readFile(path.join(root, file), 'utf8'))) offenders.push(file);
    }
    assert.deepEqual(offenders, [], 'open the page with openPage (src/launch.ts), which keeps the token out of argv');
  });

  it('is how npm start --open opens the page: open gets the redirect file, no command line holds the token', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
    const home = scratchHome();
    const commands = path.join(home, 'commands.jsonl');
    // A Bulbboard already holds the port, so this start opens that one's page and exits.
    const { code, stdout, stderr } = await start(bulbboardPort, home, { node: ['--import', FAKE_OPEN], args: ['--open'], env: { BULBBOARD_TEST_COMMANDS: commands } });
    assert.equal(code, 1, stderr);
    // On a Mac under heavy load its 2 s check of the running Bulbboard can time out; then it says the port is in use.
    assert.match(stdout, /already running on port/, `it took the port for another program's:\n${stdout}${stderr}`);
    const ran = readFileSync(commands, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { command: string; args: string[] });
    const page = path.join(home, '.config', 'bulbboard', 'open.html');
    assert.deepEqual(
      ran.filter((c) => c.command === '/usr/bin/open'),
      [{ command: '/usr/bin/open', args: ['-a', '/Applications/Fake Browser.app', page] }],
    );
    assert.deepEqual(
      ran.filter((c) => c.args.some((arg) => arg.includes(TOKEN))),
      [],
      'no command line holds the token (ps shows them to every user)',
    );
    assert.match(readFileSync(page, 'utf8'), new RegExp(`127\\.0\\.0\\.1:${bulbboardPort}/\\?open=[0-9a-f]{32}#token=${TOKEN}`), 'the redirect file leads to the page with the token');
  });
});
