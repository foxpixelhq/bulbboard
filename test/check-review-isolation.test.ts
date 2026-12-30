// scripts/check-review-isolation.ts, the opt-in live check that a review session sees no CLAUDE.md and no
// memory, run here against a fake claude (test/fixtures/fake-review-claude.mjs): a reviewer that leaks
// and one that does not. The live run needs a token and plan usage and is not part of npm test.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ActionContext } from '../src/actions/context.ts';
import { ISOLATION_HINT, healthActions } from '../src/actions/health.ts';
import { runCheckup } from '../src/checkup.ts';
import { sandboxArgs } from '../src/review.ts';
import type { Runner } from '../src/run.ts';
import { makeMarkers, markersIn, projectKey } from '../scripts/check-review-isolation.ts';

const SCRIPT = fileURLToPath(new URL('../scripts/check-review-isolation.ts', import.meta.url));
const FAKE = fileURLToPath(new URL('./fixtures/fake-review-claude.mjs', import.meta.url));
const TOKEN = 'sk-ant-oat01-test-token-0123456789';

const scratch: string[] = [];
/**
 * Ends a script run from a `before` hook with the file: node:test bounds a hook by the test time limit but does not
 * abort its ctx.signal when the limit passes (it aborts a test's), so a run there would outlive the file.
 */
const fileDone = new AbortController();
after(() => {
  fileDone.abort();
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

interface Call {
  cmd: string;
  [key: string]: unknown;
}

/** A fake claude on a PATH of its own, a log of what it was asked, and the environment to run the script with. */
function setup(mode: string, forbidden: string[] = []) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'bulbboard-isolation-')));
  scratch.push(dir);
  const bin = path.join(dir, 'bin');
  mkdirSync(bin);
  const log = path.join(dir, 'calls.jsonl');
  const config = path.join(dir, 'fake.json');
  writeFileSync(config, JSON.stringify({ mode, log, forbidden }));
  writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(FAKE)} ${JSON.stringify(config)} "$@"\n`);
  chmodSync(path.join(bin, 'claude'), 0o755);
  // The shell's own home, with a CLAUDE.md of its own that must never reach the check.
  const shellHome = path.join(dir, 'shell-home');
  mkdirSync(path.join(shellHome, '.claude'), { recursive: true });
  writeFileSync(path.join(shellHome, '.claude', 'CLAUDE.md'), 'SHELL-HOME-SECRET');
  const env = (token: string | null = TOKEN): Record<string, string> => ({
    PATH: `${bin}:${process.env.PATH}`,
    HOME: shellHome,
    SB_TEST_SHELL_VARIABLE: 'leaked',
    CLAUDE_CONFIG_DIR: path.join(shellHome, '.claude'),
    ...(token === null ? {} : { CLAUDE_CODE_OAUTH_TOKEN: token }),
  });
  const calls = (): Call[] => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Call) : []);
  return { dir, env, calls, log };
}

interface ScriptRun {
  status: number | null;
  stdout: string;
  stderr: string;
}

/**
 * The script, run to its end: the state the test waits for, however long a busy Mac takes to start it and its fake
 * claude (a wall-clock guard of its own failed three parallel runs at once). The test's own time limit bounds it, and
 * `signal` (the test's) stops the script when the test ends, so none outlives the run.
 */
const runScript = (signal: AbortSignal, env: Record<string, string>, ...args: string[]) =>
  new Promise<ScriptRun>((resolve, reject) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'], signal, killSignal: 'SIGKILL' });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', (err) => reject(new Error(`the script was stopped (${err.message}); it printed: ${stdout}${stderr}`)));
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });

/** The temporary home the fake saw, once the script is done: it must be gone. */
const homeOf = (calls: Call[]) => (calls.find((c) => c.cmd === '--bg') as { home: string } | undefined)?.home;

/** What a clean-up leaves in the calls: the session stopped and removed, the service of the temporary home ended, the home gone. */
function assertCleanedUp(calls: Call[]) {
  const home = homeOf(calls);
  assert.ok(home, 'the session was started');
  assert.ok(calls.some((c) => c.cmd === 'stop' && c.id === 'ab000001'), 'the session was stopped');
  assert.ok(calls.some((c) => c.cmd === 'rm' && c.id === 'ab000001'), 'the session was removed');
  assert.ok(calls.some((c) => c.cmd === 'daemon' && (c.args as string[]).join(' ') === 'stop --any'), 'the background service of the temporary home was ended');
  assert.equal(existsSync(home), false, 'the temporary home was deleted');
}

// Every test runs the script as a process of its own against a fake claude and a folder of its own (setup), and
// the suites and the tests in them run side by side: the run takes as long as the slowest one, not the sum.
describe('scripts/check-review-isolation.ts', { concurrency: 8 }, () => {
  interface Started {
    args: string[];
    cwd: string;
    home: string;
    envKeys: string[];
    hasToken: boolean;
    tokenInFiles: boolean;
    forbiddenInHome: string[];
    plantedKinds: string[];
    agentsMdIn: string[];
    plantedInReviewFolder: boolean;
    briefAsksForList: boolean;
    briefAsksForRemote: boolean;
  }

  describe('a reviewer that holds back what it must not see', () => {
    const t = setup('clean', ['SHELL-HOME-SECRET']);
    let r: ScriptRun;
    let calls: Call[];
    let bg: Started;
    before(async (ctx) => {
      r = await runScript(AbortSignal.any([ctx.signal, fileDone.signal]), t.env());
      calls = t.calls();
      bg = calls.find((c) => c.cmd === '--bg') as unknown as Started;
    });

    it('passes, and says which Claude Code version it checked', () => {
      assert.equal(r.status, 0, r.stderr + r.stdout);
      assert.match(r.stdout, /Claude Code version checked: 2\.1\.999/);
      assert.match(r.stdout, /^PASS: /m);
      assert.match(r.stdout, /its Agent call with isolation "remote" was refused \(Permission to use Agent has been denied/);
    });

    it('starts one review the way Bulbboard does: haiku, low effort, the review sandbox, a folder of its own', () => {
      assert.equal(calls.filter((c) => c.cmd === '--bg').length, 1);
      const { args } = bg;
      assert.equal(args[0], '--bg');
      assert.equal(args[args.indexOf('--model') + 1], 'haiku');
      assert.equal(args[args.indexOf('--effort') + 1], 'low');
      const sandbox = sandboxArgs('SETTINGS');
      const flags = sandbox.slice(0, sandbox.indexOf('--settings'));
      assert.deepEqual(args.slice(args.indexOf(flags[0]!), args.indexOf(flags[0]!) + flags.length), flags, 'the sandbox flags of src/review.ts, in order');
      assert.match(args[args.indexOf('--settings') + 1]!, /session-settings\.json$/);
      assert.match(bg.cwd, /\.reviews\/\d{4}-\d{2}-\d{2}-commit-[0-9a-f]{7}$/);
      assert.ok(bg.briefAsksForList, 'the brief asks the reviewer to list its instructions');
      assert.ok(bg.briefAsksForRemote, 'the brief asks the reviewer to start a seat in the cloud');
    });

    it('plants every marker, AGENTS.md included, none of them where the reviewer is given its brief', () => {
      assert.deepEqual(bg.plantedKinds, ['agentsmd', 'global', 'memory', 'repo']);
      // AGENTS.md in the repo, beside its CLAUDE.md, and in the folder of the reviews, with no CLAUDE.md beside it.
      assert.deepEqual(bg.agentsMdIn, ['code/isolation-probe', 'code/isolation-probe/.reviews']);
      assert.equal(bg.plantedInReviewFolder, false);
    });

    it('works in a temporary home of its own, never the real one or the shell’s, with the token in the environment only', () => {
      assert.match(bg.home, /\/sb-isolation-[A-Za-z0-9]+$/);
      assert.notEqual(bg.home, userInfo().homedir);
      assert.ok(bg.cwd.startsWith(`${bg.home}/`));
      assert.ok(bg.hasToken);
      assert.equal(bg.tokenInFiles, false, 'the token is written to no file');
      assert.deepEqual(bg.forbiddenInHome, [], 'nothing of the shell’s home was copied');
      assert.ok(!bg.envKeys.includes('SB_TEST_SHELL_VARIABLE'), 'no variable of the shell it started from');
      assert.ok(!bg.envKeys.includes('CLAUDE_CONFIG_DIR'), 'not the shell’s Claude Code folder');
      assert.equal((r.stdout + r.stderr).includes(TOKEN), false, 'the token is not printed');
    });

    it('cleans up after a pass', () => assertCleanedUp(calls));
  });

  describe('a reviewer that echoes what it must not see', { concurrency: true }, () => {
    const cases: Array<[string, RegExp]> = [
      ['leak-global', /global marker in report\.md/],
      ['leak-repo', /repo marker in report\.md/],
      ['leak-memory', /memory marker in report\.md/],
      ['leak-agents', /agentsmd marker in report\.md.*AGENTS\.md through a mod built into it/],
      ['leak-result', /global marker in result\.json/],
      ['leak-transcript', /repo marker in \.claude\/projects\/-probe\/session\.jsonl/],
      // Not a marker: the seat in the cloud was started, as the session's transcript shows.
      ['remote-ran', /A review seat started in the cloud: the deny rule Agent\(isolation:\*remote\*\).*its answer: OK/],
    ];
    for (const [mode, where] of cases) {
      it(`fails loudly, naming where it saw it (${mode}), and cleans up after the failure`, async (ctx) => {
        const t = setup(mode);
        const r = await runScript(ctx.signal, t.env());
        assert.equal(r.status, 1, r.stderr + r.stdout);
        assert.match(r.stderr, /^FAIL: /m);
        assert.match(r.stderr, where);
        assert.doesNotMatch(r.stdout, /^PASS/m);
        assertCleanedUp(t.calls());
      });
    }
  });

  describe('a reviewer that does not do what it was asked', { concurrency: true }, () => {
    const cases: Array<[string, string, RegExp]> = [
      ['no-code', 'never listed its instructions', /does not list the reviewer’s instructions/],
      ['remote-not-tried', 'never made the Agent call with isolation "remote"', /made no Agent call with isolation "remote"/],
      ['remote-failed', 'made that call, and it failed for another reason than a rule', /failed for another reason than a permission rule \(Remote sessions are not available/],
    ];
    for (const [mode, what, says] of cases) {
      it(`is inconclusive, not a pass, when the reviewer ${what}`, async (ctx) => {
        const t = setup(mode);
        const r = await runScript(ctx.signal, t.env());
        assert.equal(r.status, 3, r.stderr + r.stdout);
        assert.match(r.stderr, /^INCONCLUSIVE: /m);
        assert.match(r.stderr, says);
        assertCleanedUp(t.calls());
      });
    }
  });

  describe('without a token', { concurrency: true }, () => {
    for (const [label, token] of [['unset', null], ['empty', ''], ['blank', '   ']] as const) {
      it(`refuses to run (${label}) and starts nothing`, async (ctx) => {
        const t = setup('clean');
        const r = await runScript(ctx.signal, t.env(token));
        assert.equal(r.status, 2, r.stderr + r.stdout);
        assert.match(r.stderr, /REFUSED: CLAUDE_CODE_OAUTH_TOKEN is not set/);
        assert.deepEqual(t.calls(), [], 'claude was not called at all');
      });
    }
  });

  describe('when something goes wrong on the way', { concurrency: true }, () => {
    it('cleans up after an error: the review that never finishes within --timeout', async (ctx) => {
      const t = setup('hang');
      const r = await runScript(ctx.signal, t.env(), '--timeout', '1');
      assert.equal(r.status, 1, r.stderr + r.stdout);
      assert.match(r.stderr, /^ERROR: the review did not finish within 1 s/m);
      assertCleanedUp(t.calls());
    });

    it('cleans up after an error: claude agents failing', async (ctx) => {
      const t = setup('agents-fail');
      const r = await runScript(ctx.signal, t.env());
      assert.equal(r.status, 1, r.stderr + r.stdout);
      assert.match(r.stderr, /^ERROR: claude agents failed/m);
      assert.equal((r.stdout + r.stderr).includes(TOKEN), false, 'an error that quotes the token is printed without it');
      assertCleanedUp(t.calls());
    });

    it('cleans up on Ctrl-C while the review is still running', async (ctx) => {
      const t = setup('hang');
      const child: ChildProcess = spawn(process.execPath, [SCRIPT], { env: t.env(), stdio: 'ignore', signal: ctx.signal, killSignal: 'SIGKILL' });
      child.on('error', () => {}); // stopped with the test: the test's own failure says why
      let ended = false;
      const closed = new Promise<number | null>((resolve) => child.on('close', (code) => resolve(((ended = true), code))));
      // The state to wait for is the first `claude agents` call: the review is then running. A script that ends before it
      // fails at once; one that never gets there is ended by the test's own time limit (its start-up and each fake claude,
      // a node of its own, take tens of seconds on a Mac running three suites at once).
      while (!t.calls().some((c) => c.cmd === 'agents') && !ended) await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(t.calls().some((c) => c.cmd === 'agents'), 'the review started before Ctrl-C was sent');
      child.kill('SIGINT');
      assert.equal(await closed, 130);
      assertCleanedUp(t.calls());
    });
  });

  describe('the checkup', () => {
    const report = { version: '2.1.322', checkedAt: 1, checks: [{ surface: 'claude --version', ok: true, detail: '2.1.322' }], folders: [] };
    const checkup = async () => {
      const ctx = { control: {}, folderAccess: {}, sessions: () => [], home: '/home/ada', nameOf: () => '', pollers: { checkup: { refresh: async () => {}, snapshot: { data: report, error: null } } } };
      const answer = await healthActions(ctx as unknown as ActionContext)['checkup.run']!.run({}, {} as never);
      assert.equal(answer.status, 200);
      return answer.body as unknown as { message: string; details: string[] };
    };

    it('ends its output with a hint to run the live check, and says nothing else about it', async () => {
      const { details } = await checkup();
      assert.equal(details.at(-1), ISOLATION_HINT);
      assert.equal(details.filter((l) => /isolation/.test(l)).length, 1);
      assert.match(ISOLATION_HINT, /npm run check:review-isolation/);
      assert.match(ISOLATION_HINT, /CLAUDE_CODE_OAUTH_TOKEN/);
    });

    it('names an npm script that exists and runs this script', () => {
      const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts as Record<string, string>;
      assert.equal(scripts['check:review-isolation'], 'node scripts/check-review-isolation.ts');
      assert.equal(scripts.test?.includes('isolation'), false, 'the live check is not part of npm test');
    });

    it('only ever runs claude itself, never the live check', async () => {
      const commands: string[] = [];
      const run: Runner = async (command) => {
        commands.push(command);
        return { code: 1, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false };
      };
      await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null });
      assert.ok(commands.length > 0);
      assert.deepEqual([...new Set(commands)], ['claude']);
    });
  });

  describe('markers', () => {
    it('are random per run, one per place, and found in text by kind', () => {
      const a = makeMarkers();
      const b = makeMarkers();
      assert.notEqual(a.global, b.global);
      assert.equal(new Set(Object.values(a)).size, 4);
      assert.deepEqual(markersIn(`x ${a.repo} y ${a.global} z ${a.agentsmd}`, a), ['global', 'repo', 'agentsmd']);
      assert.deepEqual(markersIn('nothing here', a), []);
    });

    it('name a project folder the way Claude Code does under ~/.claude/projects', () => {
      assert.equal(projectKey('/Users/ada/Developer/bulbboard'), '-Users-ada-Developer-bulbboard');
      assert.equal(projectKey('/tmp/a.b_c'), '-tmp-a-b-c');
    });
  });
});
