// The page at the end of `bulbboard setup` (src/setupOpen.ts): opened once the server answers, the way
// `bulbboard open` does, for a person at a terminal only; `bulbboard open` is printed every time.
import { describe, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleepFor } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { InstallContext } from '../src/install.ts';
import type { Runner } from '../src/run.ts';
import { runSetup } from '../src/setupCli.ts';
import { type PageOpener, openWhenAnswering, pageOpener } from '../src/setupOpen.ts';
import { scratch, startBulbboard } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
/** A 3 s wait on a clock of the test's own: each pause moves it on, nothing waits. */
function noWait() {
  let clock = 0;
  return { waitMs: 3_000, pauseMs: 1_000, now: () => clock, sleep: async (ms: number) => void (clock += ms) };
}

/** A server that answers from the `answersFrom`-th ask on (never: Infinity), and a browser that records each open. */
function fakeOpener(answersFrom: number, openProblem: string | null = null) {
  const seen = { asks: 0, opened: 0 };
  const opener: PageOpener = {
    answers: async () => ++seen.asks >= answersFrom,
    open: async () => {
      seen.opened++;
      return openProblem;
    },
  };
  return { opener, seen };
}

describe('openWhenAnswering', () => {
  it('opens once the server answers, and not at all when it never does or the browser fails', async () => {
    for (const [what, answersFrom, problem, asks, opened, said] of [
      ['at once', 1, null, 1, 1, /^Opened the page in your browser\.$/],
      ['on the third ask', 3, null, 3, 1, /^Opened the page/],
      ['never, within the wait', Infinity, null, 3, 0, /^The server did not answer within 3 s, so the page was not opened/],
      ['but no browser opens', 1, 'xdg-open: not found', 1, 1, /^Could not open the page: xdg-open: not found$/],
    ] as const) {
      const { opener, seen } = fakeOpener(answersFrom, problem);
      assert.match(await openWhenAnswering(opener, noWait()), said, what);
      assert.deepEqual(seen, { asks, opened }, what);
    }
  });

  it('ends at its deadline on the real clock however slow lsof is: each ask gets what is left, and one that hangs is cut off', { timeout: 30_000 }, async (t) => {
    const home = scratch(t, 'setup-open-slow');
    const env = { HOME: home, BULBBOARD_HOME: path.join(home, 'bb'), PATH: '/usr/bin:/bin', BULBBOARD_PORT: '9' };
    mkdirSync(env.BULBBOARD_HOME);
    writeFileSync(path.join(env.BULBBOARD_HOME, 'token'), 'a-token-of-the-test\n');
    const WAIT_MS = 1_500;
    for (const [what, hangs] of [
      ['an lsof that runs to its time limit each time', false],
      ['an lsof that hangs past any limit', true],
    ] as const) {
      const limits: number[] = [];
      // lsof (or ss) on a Mac under heavy load: it answers nothing until its time limit, or not even then.
      const slow: Runner = async (_command, _args, options) => {
        limits.push(options.timeoutMs);
        await sleepFor(hangs ? 5_000 : options.timeoutMs, undefined, { ref: false });
        return { code: null, stdout: '', stderr: '', timedOut: true, spawnError: null, durationMs: options.timeoutMs, truncated: false };
      };
      const started = performance.now();
      const said = await openWhenAnswering(pageOpener(env, slow), { waitMs: WAIT_MS, pauseMs: 200 });
      const took = performance.now() - started;
      assert.match(said, /^The server did not answer within 2 s/, what);
      assert.ok(took < WAIT_MS + 700, `${what}: ended after ${Math.round(took)} ms, past its ${WAIT_MS} ms`);
      assert.ok(limits.length > 0 && limits.every((ms) => ms <= WAIT_MS / 3), `${what}: each lsof within a third of what was left: ${limits.join(', ')}`);
    }
  });
});

describe('pageOpener', () => {
  it('counts a server as answering only once its data folder has a token it takes', { timeout: 60_000 }, async (t) => {
    const home = scratch(t, 'setup-open-server');
    const env = { HOME: home, BULBBOARD_HOME: path.join(home, 'bb'), PATH: '/usr/bin:/bin' };
    const server = await startBulbboard(env);
    t.after(() => server.stop());
    const port = String(server.port);
    for (const [what, folder, answers] of [
      ['the folder the server uses', env.BULBBOARD_HOME, true],
      ['a folder with no token yet (before the first start)', path.join(home, 'other'), false],
    ] as const) {
      assert.equal(await pageOpener({ ...env, BULBBOARD_HOME: folder, BULBBOARD_PORT: port }).answers(10_000), answers, what);
    }
  });
});

describe('bulbboard setup at its end', () => {
  /** A scratch macOS home whose launchctl and claude are fakes; setup's own steps write into it. */
  function context(): InstallContext {
    const home = scratch(null, 'setup-open');
    mkdirSync(path.join(home, 'Documents'), { recursive: true });
    return {
      home,
      projectRoot,
      env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: '/usr/bin:/bin' },
      gitName: 'Ada Lovelace',
      exec: async (command) => ({ code: 0, stdout: command === 'claude' ? '2.1.399 (Claude Code)' : 'git version 2.50.1', stderr: '' }),
      portBusy: async () => false,
      uid: 501,
      node: '/Users/ada/.nvm/versions/node/v24.3.0/bin/node',
      os: 'darwin',
    };
  }

  /** Runs setup with its output caught; the claude check of the server's PATH answers yes. */
  async function setup(t: TestContext, argv: string[], stdoutTerminal: boolean, opener: PageOpener) {
    const lines: string[] = [];
    t.mock.method(console, 'log', (...a: unknown[]) => lines.push(a.join(' ')));
    t.mock.method(console, 'warn', () => {});
    const code = await runSetup(argv, projectRoot, {
      terminal: true,
      stdoutTerminal,
      context: async () => context(),
      run: async () => ({ code: 0, stdout: '/Users/ada/.local/bin/claude\n', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false }),
      opener,
      openWait: noWait(),
    });
    t.mock.restoreAll();
    return { code, out: lines.join('\n') };
  }

  it('opens the page only for a person at a terminal, after real changes and a server that answers, and always prints bulbboard open', async (t) => {
    const OPEN = /Open the page: bulbboard open/;
    for (const [what, argv, terminal, answersFrom, opened, said] of [
      ['a terminal, the server answers', ['--yes', '--no-app'], true, 1, 1, /Opened the page in your browser\./],
      ['no terminal on stdout (a script, Homebrew)', ['--yes', '--no-app'], false, 1, 0, null],
      ['a dry run', ['--dry-run', '--no-app'], true, 1, 0, null],
      ['the server did not start', ['--yes', '--no-app'], true, Infinity, 0, /The server did not answer within 3 s, so the page was not opened/],
      ['no login item, so no server setup started', ['--yes', '--no-app', '--no-login'], true, 1, 0, null],
    ] as const) {
      const words: readonly string[] = argv;
      const { opener, seen } = fakeOpener(answersFrom);
      const { code, out } = await setup(t, [...words], terminal, opener);
      assert.equal(code, 0, `${what}: ${out}`);
      assert.equal(seen.opened, opened, `${what}: page opened`);
      if (said) assert.match(out, said, what);
      else assert.equal(seen.asks, 0, `${what}: the server is not even asked`);
      if (!words.includes('--dry-run')) assert.match(out, words.includes('--no-login') ? /bulbboard serve --open/ : OPEN, `${what}: the command is printed`);
    }
  });
});

describe('bulbboard setup and a findings folder another tool filled', () => {
  it('never asks: its own folder with --yes, said in the output, and adopts only with --adopt-findings', async (t) => {
    const rows: Array<[string, string[], 'adopt' | 'own' | 'kept']> = [
      ['--yes: its own folder, said in the output', ['--yes', '--no-app'], 'own'],
      ['--yes --adopt-findings', ['--yes', '--no-app', '--adopt-findings'], 'adopt'],
      ['settings exist already: the folder was settled then', ['--yes', '--no-app'], 'kept'],
    ];
    for (const [what, argv, expected] of rows) {
      const home = scratch(null, 'setup-findings');
      mkdirSync(path.join(home, '.claude', 'findings'), { recursive: true });
      for (const name of ['a.json', 'b.json']) writeFileSync(path.join(home, '.claude', 'findings', name), '{}');
      if (expected === 'kept') {
        mkdirSync(path.join(home, '.config', 'bulbboard'), { recursive: true });
        writeFileSync(path.join(home, '.config', 'bulbboard', 'settings.json'), '{}\n');
      }
      const questions: string[] = [];
      const lines: string[] = [];
      t.mock.method(console, 'log', (...a: unknown[]) => lines.push(a.join(' ')));
      t.mock.method(console, 'warn', () => {});
      const code = await runSetup(argv, projectRoot, {
        terminal: true,
        stdoutTerminal: false,
        context: async () => ({
          home,
          projectRoot,
          env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: '/usr/bin:/bin' },
          gitName: null,
          exec: async (command) => ({ code: 0, stdout: command === 'claude' ? '2.1.399 (Claude Code)' : 'git version 2.50.1', stderr: '' }),
          portBusy: async () => false,
          uid: 501,
          node: '/Users/ada/.nvm/versions/node/v24.3.0/bin/node',
          os: 'darwin',
        }),
        run: async () => ({ code: 0, stdout: '/Users/ada/.local/bin/claude\n', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false }),
        ask: async (question) => {
          questions.push(question);
          return '';
        },
        opener: fakeOpener(1).opener,
        openWait: noWait(),
      });
      t.mock.restoreAll();
      const out = lines.join('\n');
      assert.equal(code, 0, `${what}: ${out}`);
      assert.deepEqual(questions, [], `${what}: nothing asked`);
      const saved = JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'settings.json'), 'utf8')) as Record<string, unknown>;
      assert.equal(saved.findingsDir, expected === 'own' ? '~/.config/bulbboard/findings' : undefined, what);
      if (expected === 'kept') {
        assert.doesNotMatch(out, /did not create/, what);
        continue;
      }
      assert.match(out, /~\/\.claude\/findings holds 2 files that Bulbboard did not create/, what);
      assert.match(out, expected === 'own' ? /Start with an empty Inbox: your 2 files stay where they are/ : /Use my existing findings: the Inbox shows them.*Your files stay where they are/, what);
      assert.doesNotMatch(out, /leaves yours alone|Bulbboard adopts it/, `${what}: the old words are gone`);
    }
  });
});

describe('bulbboard setup alone', () => {
  it('asks nothing and opens Bulbboard as bulbboard does; an install option alone or no terminal changes nothing', async (t) => {
    const rows: Array<[string, string[], boolean, number, boolean, RegExp | null]> = [
      // what, argv, a terminal, exit code, opened as `bulbboard`, what stderr says
      ['alone, in a terminal', [], true, 0, true, null],
      ['alone with --agent claude', ['--agent', 'claude'], true, 0, true, null],
      ['an install option without --yes', ['--no-login'], true, 2, false, /^--no-login goes with --yes or --dry-run\. bulbboard setup alone asks nothing/],
      ['alone, without a terminal (a script, a session)', [], false, 2, false, /^bulbboard setup alone opens the setup guide for a person at a terminal/],
    ];
    for (const [what, argv, terminal, code, opens, said] of rows) {
      const home = scratch(t, 'setup-alone');
      const env = { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: '/usr/bin:/bin' };
      const questions: string[] = [];
      const errors: string[] = [];
      let opened = 0;
      t.mock.method(console, 'log', () => {});
      t.mock.method(console, 'error', (...a: unknown[]) => errors.push(a.join(' ')));
      const exit = await runSetup(argv, projectRoot, {
        terminal,
        stdoutTerminal: terminal,
        context: async () => ({
          home, projectRoot, env, gitName: null, uid: 501, node: '/Users/ada/.nvm/versions/node/v24.3.0/bin/node', os: 'darwin',
          exec: async () => ({ code: 0, stdout: '', stderr: '' }),
          portBusy: async () => false,
        }),
        ask: async (question) => {
          questions.push(question);
          return 'y';
        },
        openBulbboard: async () => {
          opened++;
          return 0;
        },
      });
      t.mock.restoreAll();
      assert.equal(exit, code, `${what}: ${errors.join(' ')}`);
      assert.equal(opened, opens ? 1 : 0, `${what}: opened as bulbboard`);
      assert.deepEqual(questions, [], `${what}: nothing asked`);
      if (said) assert.match(errors.join('\n'), said, what);
      // Nothing written by setup itself: the guide makes each change.
      for (const place of ['.config', '.claude', 'Library']) assert.equal(existsSync(path.join(home, place)), false, `${what}: ${place} untouched`);
    }
  });
});
