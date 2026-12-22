// npm test (scripts/test.ts): the unit tests run in parallel under node --test, and the page tests (the Playwright
// specs under test/e2e) after them, through scripts/e2e-run.ts on Playwright's own workers.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type AllowedSkip, ALLOWED_SKIPS_FILE, type Group, allowedSkipLines, endLeftRunning, gateProblem, loadAllowedSkips, main, nodeArgs, quietReport, run, runsOf, skippedTests, testFiles } from '../scripts/test.ts';

const TEST_DIR = import.meta.dirname;

describe('npm test', () => {
  it('runs every Playwright spec under e2e with the page tests, and every other test file with the unit tests', () => {
    const { unit, e2e } = testFiles();
    const all = [...unit, ...e2e];
    assert.equal(new Set(all).size, all.length, 'no file runs twice');
    assert.ok(unit.every((f) => f.endsWith('.test.ts')), 'the unit tests: every *.test.ts');
    assert.ok(e2e.length > 0 && e2e.every((f) => f.endsWith('.spec.ts') && f.includes(`${path.sep}e2e${path.sep}`)), `the Playwright page tests: ${e2e.join(', ')}`);
    // The runs: the unit tests, the Playwright run last; a folder with no spec has none.
    const runs: Array<[string, Group[], Group[]]> = [
      ['this repo', [], ['unit', 'e2e']],
      ['asked for', ['e2e'], ['e2e']],
    ];
    for (const [name, asked, expected] of runs) assert.deepEqual(runsOf({ unit, e2e }, asked), expected, name);
    assert.deepEqual(runsOf({ unit, e2e: [] }), ['unit'], 'a fixture folder with no spec');
    const names = (files: string[]) => files.map((f) => path.basename(f));
    assert.ok(names(e2e).includes('status-screen.spec.ts') && names(e2e).includes('handshake.spec.ts'), `the page tests: ${names(e2e).join(', ')}`);
    assert.ok(names(unit).includes('handshake.test.ts') && names(unit).includes('chrome-gate.test.ts'), 'a test of the proof in Node, and one that only asks where the browser is, run with the unit tests');
    assert.ok(names(unit).includes('test-script.test.ts'));
  });

  it('finds test files in folders too, and only *.test.ts and the specs under e2e', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-test-files-'));
    try {
      mkdirSync(path.join(dir, 'more'));
      writeFileSync(path.join(dir, 'a.test.ts'), `import { it } from 'node:test';\n`);
      writeFileSync(path.join(dir, 'more', 'b.test.ts'), `import { it } from 'node:test';\n`);
      writeFileSync(path.join(dir, 'notes.md'), 'not a test');
      // Playwright: a spec under e2e/ is a page test of npm test; one elsewhere (the screenshot suite's) is not.
      mkdirSync(path.join(dir, 'e2e', 'pages'), { recursive: true });
      mkdirSync(path.join(dir, 'visual'));
      writeFileSync(path.join(dir, 'e2e', 'team.spec.ts'), '');
      writeFileSync(path.join(dir, 'e2e', 'pages', 'team.ts'), '');
      writeFileSync(path.join(dir, 'visual', 'status.spec.ts'), '');
      assert.deepEqual(testFiles(dir), { unit: [path.join(dir, 'a.test.ts'), path.join(dir, 'more', 'b.test.ts')], e2e: [path.join(dir, 'e2e', 'team.spec.ts')] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs the page tests through scripts/e2e-run.ts, the name pattern as --grep and node --test\'s options left out', () => {
    const specs = [path.join(TEST_DIR, 'e2e', 'team.spec.ts')];
    const e2e = nodeArgs('e2e', specs, ['--test-concurrency=4', '--test-name-pattern=lamp']);
    assert.deepEqual(e2e, [path.join(TEST_DIR, '..', 'scripts', 'e2e-run.ts'), '--grep', 'lamp', ...specs]);
    // A shard (CI splits the page tests over runners) goes through; a malformed one does not reach Playwright.
    assert.deepEqual(nodeArgs('e2e', [], ['--shard=2/3']).slice(1), ['--shard=2/3']);
    assert.deepEqual(nodeArgs('e2e', [], ['--shard=2', '--shard=a/b']).slice(1), []);
  });

  it('runs the unit tests in parallel, as many at once as node --test or the caller says', () => {
    const args = nodeArgs('unit', [path.join(TEST_DIR, 'store.test.ts')]);
    assert.deepEqual(args.slice(0, 3), ['--test', '--test-timeout=120000', '--test-force-exit']);
    assert.ok(!args.some((a) => a.startsWith('--test-concurrency')), 'node --test picks: the cores less one');
    assert.ok(nodeArgs('unit', [], ['--test-concurrency=2']).includes('--test-concurrency=2'), 'as a three-core CI runner does');
  });

  describe('gate mode', () => {
    const fixture = (body: string) => {
      const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-gate-'));
      writeFileSync(path.join(dir, 'a.test.ts'), `import { it } from 'node:test';\nit('runs', () => {});\n${body}\n`);
      return dir;
    };
    const go = async (body: string, gate: boolean, extra: { allowedSkips?: AllowedSkip[]; os?: string } = {}) => {
      const dir = fixture(body);
      let out = '';
      try {
        const code = await main(['unit'], { dir, logFile: path.join(dir, 'full.log'), gate, ...extra, write: (t) => void (out += t) });
        return { code, out };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('fails a run with a skipped test, which a run outside the gate passes', async () => {
      const skipped = `it('needs Chrome', { skip: 'no Chrome' }, () => {});`;
      const outside = await go(skipped, false);
      assert.equal(outside.code, 0, outside.out);
      const gated = await go(skipped, true);
      assert.equal(gated.code, 1, gated.out);
      assert.match(gated.out, /^# Gate: the unit tests fail it: 1 skipped and 0 todo of 2/m);
    });

    it('names how node --test ended when a test ends the run before its totals', async () => {
      const { code, out } = await go(`it('ends the run', () => { process.kill(process.ppid, 'SIGKILL'); });`, true);
      assert.equal(code, 1, out);
      assert.match(out, /^# Gate: the unit tests fail it: no totals in the output: the run did not finish \(node --test ended by SIGKILL; its last line: /m);
    });

    it('passes a run where every test ran, and tells the tests it is CI so a missing Chrome throws', async () => {
      const { code, out } = await go(`it('sees CI', () => { if (process.env.CI !== '1' && process.env.CI !== 'true') throw new Error('CI is ' + process.env.CI); });`, true);
      assert.equal(code, 0, out);
      assert.ok(!out.includes('# Gate'), out);
    });

    it('names what a test leaves in the temp folder, and fails a gate run for it', async () => {
      const litter = `import { mkdtempSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport path from 'node:path';\nit('litters', () => { mkdtempSync(path.join(tmpdir(), 'forgotten-')); });`;
      const outside = await go(litter, false);
      assert.equal(outside.code, 0, outside.out);
      assert.match(outside.out, /^# Left in the temp folder by the unit tests: 1 \(forgotten-\w+\)$/m);
      const gated = await go(litter, true);
      assert.equal(gated.code, 1, gated.out);
      assert.match(gated.out, /^# Gate: the unit tests fail it: a test left files in the temp folder$/m);
      const clean = await go('', true);
      assert.equal(clean.code, 0, clean.out);
      assert.ok(!clean.out.includes('# Left'), clean.out);
    });

    it('names and ends a process a test left running with a file of its temp folder, and fails a gate run for it', async () => {
      // A helper that outlives its test, as the race writer in trust.test.ts once did: it says its pid in a file outside the run.
      const pidFile = path.join(mkdtempSync(path.join(tmpdir(), 'bulbboard-gate-pid-')), 'pid');
      const stray = `import { spawn } from 'node:child_process';\nimport { writeFileSync } from 'node:fs';\nimport { tmpdir } from 'node:os';\nimport path from 'node:path';\nit('leaves a writer', () => { const p = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', path.join(tmpdir(), 'file')], { detached: true, stdio: 'ignore' }); p.unref(); writeFileSync(${JSON.stringify(pidFile)}, String(p.pid)); });`;
      const alive = (pid: number) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      try {
        for (const gate of [false, true]) {
          const { code, out } = await go(stray, gate);
          const pid = Number(readFileSync(pidFile, 'utf8'));
          // The pid alone: the command after it starts with Node's path, as long as the machine makes it.
          assert.match(out, new RegExp(`^# Left running by the unit tests, now ended: 1 \\(${pid} `, 'm'));
          for (let polls = 0; alive(pid); polls++) {
            assert.ok(polls < 200, `process ${pid} was ended`);
            await new Promise((r) => setTimeout(r, 10));
          }
          assert.equal(code, gate ? 1 : 0, out);
          if (gate) assert.match(out, /^# Gate: the unit tests fail it: a test left a process running$/m);
        }
        const clean = await go('', true);
        assert.ok(!clean.out.includes('# Left running'), clean.out);
      } finally {
        rmSync(path.dirname(pidFile), { recursive: true, force: true });
      }
    });

    it('says why it could not list the processes, and ends none, when ps fails', () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-gate-ps-'));
      try {
        const answer = endLeftRunning(dir, () => {
          throw new Error('spawnSync ps ETIMEDOUT\nmore');
        });
        assert.deepEqual(answer, { ended: [], unlisted: 'spawnSync ps ETIMEDOUT' });
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('gateProblem reads the last totals: skipped, todo, no tests, no totals', () => {
      const totals = (tests: number, skipped: number, todo: number) => `ℹ tests ${tests}\nℹ pass ${tests - skipped - todo}\nℹ fail 0\nℹ skipped ${skipped}\nℹ todo ${todo}\n`;
      assert.equal(gateProblem(totals(5, 0, 0)), null);
      assert.match(gateProblem(totals(5, 2, 0)) ?? '', /^2 skipped and 0 todo of 5/);
      assert.match(gateProblem(totals(5, 0, 1)) ?? '', /^0 skipped and 1 todo of 5/);
      assert.equal(gateProblem(totals(0, 0, 0)), 'no tests ran');
      assert.match(gateProblem('✖ crashed') ?? '', /no totals/);
      // How node --test ended and the last line it printed: in CI the full log goes with the runner.
      const unfinished: Array<[string, { code: number; signal: NodeJS.Signals | null }, string]> = [
        ['✔ one (1ms)\n﹣ two (0ms) # macOS only\n\n', { code: 1, signal: 'SIGKILL' }, 'no totals in the output: the run did not finish (node --test ended by SIGKILL; its last line: "﹣ two (0ms) # macOS only")'],
        ['✔ one (1ms)\n', { code: 7, signal: null }, 'no totals in the output: the run did not finish (node --test exited with code 7; its last line: "✔ one (1ms)")'],
        ['', { code: 1, signal: 'SIGTERM' }, 'no totals in the output: the run did not finish (node --test ended by SIGTERM; its last line: none)'],
      ];
      for (const [output, end, reason] of unfinished) assert.equal(gateProblem(output, [], end), reason);
      assert.match(gateProblem(`# the test printed ℹ skipped 0\n${totals(3, 1, 0)}`) ?? '', /^1 skipped/, 'the last totals count');
    });

    describe('allowed skips (test/allowed-skips.json)', () => {
      const skipLine = (name: string, reason = 'macOS only') => `  ﹣ ${name} (0.2ms) # ${reason}\n`;
      const totals = (tests: number, skipped: number, todo = 0) => `ℹ tests ${tests}\nℹ pass ${tests - skipped - todo}\nℹ fail 0\nℹ skipped ${skipped}\nℹ todo ${todo}\n`;
      const list: AllowedSkip[] = [
        { name: 'needs osascript', os: 'linux', reason: 'osascript is macOS only' },
        { name: 'needs a Mac too', os: 'linux', reason: 'macOS only' },
      ];

      it('reads the skips the spec reporter names, parentheses in the name and no reason included', () => {
        const out = `${skipLine('a thing (with parens) x', 'no Chrome')}  ﹣ no reason (1.5ms)\n  ✔ ok (0.1ms)\n`;
        assert.deepEqual(skippedTests(out), [{ name: 'a thing (with parens) x', reason: 'no Chrome' }, { name: 'no reason', reason: '' }]);
      });

      it('gateProblem lets a named skip pass only when its name is allowed, and names the one that is not', () => {
        const out = skipLine('needs osascript') + totals(5, 1);
        assert.equal(gateProblem(out, ['needs osascript']), null);
        assert.match(gateProblem(out) ?? '', /^1 skipped and 0 todo of 5.*not allowed: "needs osascript"/);
        assert.match(gateProblem(out, ['something else']) ?? '', /not allowed: "needs osascript"/);
        const mixed = skipLine('needs osascript') + skipLine('needs Chrome', 'no Chrome') + totals(6, 2);
        const problem = gateProblem(mixed, ['needs osascript']) ?? '';
        assert.match(problem, /not allowed: "needs Chrome"/);
        assert.ok(!problem.includes('"needs osascript"'), problem);
      });

      it('gateProblem still fails a todo test and a skip the reporter did not name, whatever is allowed', () => {
        assert.match(gateProblem(skipLine('needs osascript') + totals(5, 1, 1), ['needs osascript']) ?? '', /1 skipped and 1 todo/);
        assert.match(gateProblem(totals(5, 1), ['needs osascript']) ?? '', /^1 skipped and 0 todo of 5/);
      });

      it('prints the allowed skips by name, with their reasons, only for this OS', () => {
        const out = skipLine('needs osascript') + totals(5, 1);
        assert.deepEqual(allowedSkipLines(out, list, 'linux'), ['# Gate: skips allowed on linux by test/allowed-skips.json: 1', '#   needs osascript: osascript is macOS only']);
        assert.deepEqual(allowedSkipLines(out, list, 'darwin'), []);
        assert.deepEqual(allowedSkipLines(totals(5, 0), list, 'linux'), []);
      });

      it('a gate run passes a skip that is on the list for its OS, and prints it by name', async () => {
        const skipped = `it('needs osascript', { skip: 'macOS only' }, () => {});`;
        const { code, out } = await go(skipped, true, { allowedSkips: list, os: 'linux' });
        assert.equal(code, 0, out);
        assert.match(out, /^# Gate: skips allowed on linux by test\/allowed-skips\.json: 1$/m);
        assert.match(out, /^# {3}needs osascript: osascript is macOS only$/m);
      });

      it('a gate run fails the same skip on an OS it is not listed for, and any other skip on a listed OS', async () => {
        const skipped = `it('needs osascript', { skip: 'macOS only' }, () => {});`;
        const elsewhere = await go(skipped, true, { allowedSkips: list, os: 'darwin' });
        assert.equal(elsewhere.code, 1, elsewhere.out);
        assert.match(elsewhere.out, /^# Gate: the unit tests fail it: .*not allowed: "needs osascript"/m);
        const other = await go(`it('needs Chrome', { skip: 'no Chrome' }, () => {});`, true, { allowedSkips: list, os: 'linux' });
        assert.equal(other.code, 1, other.out);
        assert.match(other.out, /not allowed: "needs Chrome"/);
        const todo = await go(`it('later', { todo: true }, () => {});`, true, { allowedSkips: list, os: 'linux' });
        assert.equal(todo.code, 1, todo.out);
      });

      it('a whole describe skipped on Linux passes the gate by its suite name, and only when listed', async () => {
        // node --test names a skipped suite once ("﹣ <suite> (…) # reason") and counts none of its tests,
        // so an entry with the describe's name (test/allowed-skips.json, the heavy-run suites) is what the gate matches.
        const suite = `import { describe } from 'node:test';\ndescribe('a macOS-only suite', { skip: 'macOS only' }, () => {\n  it('one', () => {});\n  it('two', () => {});\n});`;
        const bySuite: AllowedSkip[] = [{ name: 'a macOS-only suite', os: 'linux', reason: 'macOS only' }];
        const listed = await go(suite, true, { allowedSkips: bySuite, os: 'linux' });
        assert.equal(listed.code, 0, listed.out);
        assert.match(listed.out, /^# {3}a macOS-only suite: macOS only$/m);
        const byTest = await go(suite, true, { allowedSkips: [{ name: 'one', os: 'linux', reason: 'macOS only' }], os: 'linux' });
        assert.equal(byTest.code, 1, byTest.out);
        assert.match(byTest.out, /not allowed: "a macOS-only suite"/, 'the names of the tests inside do not count');
      });

      it('outside the gate a skip passes and nothing is printed about the list', async () => {
        const { code, out } = await go(`it('needs Chrome', { skip: 'no Chrome' }, () => {});`, false);
        assert.equal(code, 0, out);
        assert.ok(!out.includes('# Gate'), out);
      });

      it('refuses a list with an entry missing its name, OS or reason, or listed twice', () => {
        const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-allowed-skips-'));
        try {
          const load = (value: unknown) => {
            const file = path.join(dir, 'skips.json');
            writeFileSync(file, JSON.stringify(value));
            return loadAllowedSkips(file);
          };
          assert.deepEqual(load([]), []);
          assert.throws(() => load({}), /expected a JSON array/);
          assert.throws(() => load([{ os: 'linux', reason: 'r' }]), /entry 0 has no "name"/);
          assert.throws(() => load([{ name: 'n', reason: 'r' }]), /entry 0 has no "os"/);
          assert.throws(() => load([{ name: 'n', os: 'linux', reason: ' ' }]), /entry 0 has no "reason"/);
          assert.throws(() => load([{ name: 'n', os: 'linux', reason: 'r' }, { name: 'n', os: 'linux', reason: 'again' }]), /"n" is listed twice for linux/);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      });

      it('the repo list: valid, empty on macOS, the twenty-one macOS-only tests on Linux, each name a test that exists', () => {
        const allowed = loadAllowedSkips(ALLOWED_SKIPS_FILE);
        assert.deepEqual(allowed.filter((a) => a.os === 'darwin'), [], 'on macOS the gate allows no skip');
        assert.ok(allowed.every((a) => ['darwin', 'linux', 'win32'].includes(a.os)), 'os is a process.platform value');
        assert.equal(allowed.filter((a) => a.os === 'linux').length, 21);
        const { unit, e2e } = testFiles();
        const sources = [...unit, ...e2e].map((f) => readFileSync(f, 'utf8')).join('\n');
        // Exactly once: the gate matches by name alone (the reporter prints no file), so a second test with
        // the same name would pass the gate on a skip nobody allowed.
        for (const { name } of allowed) {
          const times = sources.split(`'${name}'`).length - 1;
          assert.equal(times, 1, `"${name}" must be the name of exactly one test (found ${times}): renamed or duplicated? update test/allowed-skips.json or rename the other test`);
        }
      });
    });
  });

  describe('quiet by default', () => {
    const fixture = () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-quiet-'));
      writeFileSync(path.join(dir, 'good.test.ts'), `import { it } from 'node:test';\nit('passes quietly', () => { console.log('NOISE-FROM-A-PASSING-TEST'); });\n`);
      writeFileSync(
        path.join(dir, 'bad.test.ts'),
        `import { it } from 'node:test';\nimport assert from 'node:assert/strict';\nit('fails loudly', () => { assert.equal(1, 2, 'one is not two'); });\n`,
      );
      return dir;
    };
    const go = async (extra: string[], counts = false) => {
      const dir = fixture();
      const logFile = path.join(dir, 'full.log');
      let out = '';
      try {
        const code = await main(['unit', ...extra], { dir, logFile, counts, write: (t) => void (out += t) });
        return { code, out, log: readFileSync(logFile, 'utf8'), logFile };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('shows the totals and a failing test with its name and message, and keeps the passing noise out', async () => {
      const { code, out } = await go([], true);
      assert.equal(code, 1);
      assert.match(out, /^# Test count: unit 2 \(.* since v\d+\.\d+\.\d+\)$/m, 'the run counts its tests, against the last release');
      assert.match(out, /^ℹ pass 1$/m);
      assert.match(out, /^ℹ fail 1$/m);
      assert.match(out, /fails loudly/);
      assert.match(out, /one is not two/);
      assert.ok(!out.includes('NOISE-FROM-A-PASSING-TEST'), out);
      assert.ok(!out.includes('passes quietly'), out);
      assert.ok(!/node:internal/.test(out), 'no frames of node itself');
    });

    it('writes the whole log to a file and prints its path last', async () => {
      const { out, log, logFile } = await go([]);
      assert.match(log, /NOISE-FROM-A-PASSING-TEST/);
      assert.match(log, /passes quietly/);
      assert.ok(out.trimEnd().split('\n').at(-1)?.endsWith(logFile), out);
    });

    it('prints everything with --verbose', async () => {
      const { out } = await go(['--verbose']);
      assert.match(out, /NOISE-FROM-A-PASSING-TEST/);
      assert.match(out, /passes quietly/);
      assert.equal(out.match(/^ℹ pass 1$/gm)?.length, 1, 'the totals once, not again as a quiet report');
      assert.ok(!out.includes('--verbose prints it all'));
    });

    it('waits for the end of the output, also when the process exits before its pipes close', async () => {
      // A grandchild holds the pipe and writes after node exits: at 'exit' its line is not read yet.
      const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-close-'));
      try {
        // The grandchild writes once its parent is gone (polling the parent's pid), not after a fixed time: a start-up
        // slower than any fixed time would put the line before the exit, and the test would no longer test the exit.
        const waitForParent = `const parent = Number(process.argv[1]); const timer = setInterval(() => { try { process.kill(parent, 0); } catch { clearInterval(timer); console.log('THE-LAST-LINE'); } }, 10);`;
        const late = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(waitForParent)}, String(process.pid)], { stdio: ['ignore', 'inherit', 'inherit'] }).unref(); console.log('first');`;
        const { code, output } = await run(['-e', late], path.join(dir, 'log'), null, false);
        assert.equal(code, 0);
        assert.match(output, /THE-LAST-LINE/);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('quietReport keeps the # lines, the totals and the failures, and drops the rest', () => {
      const log = ['✔ fine (1ms)', 'noise', '# Chrome did not start', 'ℹ tests 2', 'ℹ pass 1', 'ℹ fail 1', 'ℹ duration_ms 5', '', '✖ failing tests:', '', '✖ x (1ms)', '  Error: boom', '      at node:internal/a', '      at file:///t.ts:1:1'].join('\n');
      const out = quietReport(log);
      assert.match(out, /# Chrome did not start/);
      assert.match(out, /ℹ pass 1/);
      assert.match(out, /Error: boom/);
      assert.match(out, /t\.ts:1:1/);
      assert.ok(!/✔ fine|noise|node:internal/.test(out), out);
    });
  });
});
