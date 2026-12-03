// The oldest Claude Code Bulbboard is checked against: declared once (src/claudeVersion.ts), warned
// about in the checkup and in Calls for you, never a reason to refuse to start.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_VERSION_CHECK, HELP_RECORDED_VERSION, MIN_CLAUDE_VERSION, claudeVersionProblem, compareVersions, warnIfClaudeOld } from '../src/claudeVersion.ts';
import { runCheckup } from '../src/checkup.ts';
import type { Runner } from '../src/run.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { result } from './helpers.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('MIN_CLAUDE_VERSION', () => {
  // The minimum is a decision (docs/claude-dependencies.md gives its reason), no longer the oldest recording:
  // recordings from older versions stay as samples next to the new ones. What it needs is a recording at or
  // above it, so the parsers are known to read what that Claude Code prints; a recording made on a newer
  // Claude Code has the version in its file name (claude-rm.2.1.331.recorded.txt).
  it('is no newer than the newest recording whose file name says the Claude Code it was made on', () => {
    const named = readdirSync(path.join(root, 'test', 'fixtures'))
      .flatMap((name) => /\.(2\.1\.\d{3})\.recorded\./.exec(name)?.[1] ?? [])
      .sort(compareVersions);
    assert.ok(named.length > 0, 'a recording made on a newer Claude Code has its version in the file name');
    const newest = named.at(-1)!;
    assert.ok(compareVersions(newest, MIN_CLAUDE_VERSION) >= 0, `the newest named recording is ${newest}, older than ${MIN_CLAUDE_VERSION}`);
  });

  it('is the number the README and docs/claude-dependencies.md give', () => {
    for (const file of ['README.md', path.join('docs', 'claude-dependencies.md')]) {
      assert.ok(readFileSync(path.join(root, file), 'utf8').includes(`Claude Code ${MIN_CLAUDE_VERSION}`), `${file} names ${MIN_CLAUDE_VERSION}`);
    }
  });

  it('is the bulbboard.claudeCode of package.json, which the registry check of an older Bulbboard reads to warn about Claude Code', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { bulbboard?: { claudeCode?: string } };
    assert.equal(pkg.bulbboard?.claudeCode, MIN_CLAUDE_VERSION);
  });
});

describe('HELP_RECORDED_VERSION', () => {
  // The checkup says the flags and commands it uses are listed up to this version because a recording of
  // `claude --help` (node scripts/record-fixtures.ts --only help) holds them: it is the newest such recording.
  const fixtures = path.join(root, 'test', 'fixtures');
  const helps = readdirSync(fixtures)
    .flatMap((name) => /^claude-help\.(2\.1\.\d{3})\.recorded\.txt$/.exec(name)?.[1] ?? [])
    .sort(compareVersions);

  it('is the version of the newest claude --help recording', () => {
    assert.equal(helps.at(-1), HELP_RECORDED_VERSION);
  });

  it('is a recording that lists every flag and command the checkup and the review sandbox name', () => {
    const help = readFileSync(path.join(fixtures, `claude-help.${HELP_RECORDED_VERSION}.recorded.txt`), 'utf8');
    const flags = ['--bg', '--resume', '--name', '--model', '--effort', '--safe-mode', '--restricted', '--strict-mcp-config', '--permission-mode', '--tools', '--settings'];
    for (const flag of flags) assert.ok(help.includes(flag), `${flag} is in claude --help of ${HELP_RECORDED_VERSION}`);
    assert.match(help, /dontAsk/);
    for (const command of ['agents', 'attach', 'logs', 'stop', 'rm', 'mcp']) assert.match(help, new RegExp(`^  ${command}[ |]`, 'm'), `${command} is a command`);
  });
});

describe('compareVersions', () => {
  it('compares number by number, not as text', () => {
    assert.ok(compareVersions('2.1.9', '2.1.10') < 0);
    assert.ok(compareVersions('2.2.0', '2.1.999') > 0);
    assert.equal(compareVersions('2.1.314', '2.1.314'), 0);
  });
});

describe('claudeVersionProblem', () => {
  it('is null for the minimum, anything newer, and output it cannot read', () => {
    assert.equal(claudeVersionProblem(`${MIN_CLAUDE_VERSION} (Claude Code)`), null);
    assert.equal(claudeVersionProblem('2.1.999 (Claude Code)'), null);
    assert.equal(claudeVersionProblem('3.0.0'), null);
    assert.equal(claudeVersionProblem(''), null);
    assert.equal(claudeVersionProblem('not a version'), null);
  });

  it('names the installed version, the minimum and what to do when claude is older', () => {
    const problem = claudeVersionProblem('2.1.300 (Claude Code)') ?? '';
    assert.match(problem, /2\.1\.300/);
    assert.ok(problem.includes(MIN_CLAUDE_VERSION));
    assert.match(problem, /claude update/);
  });
});

const HELP =
  'Usage: claude\n  --bg, --background\n  -r, --resume [value]\n  -n, --name <name>\n  --model <model>\n  --effort <level>\n' +
  '  --permission-mode <mode>   (choices: "acceptEdits", "auto", "dontAsk", "plan")\n' +
  '  --restricted\n  --safe-mode\n  --settings <file-or-json>\n  --strict-mcp-config\n  --tools <tools...>\n' +
  'Commands:\n  agents\n  attach <id>\n  logs <id>\n  stop|kill <id>\n  rm <id>\n  mcp\n';

const claudeAt = (version: string): Runner => async (_command, args) =>
  args[0] === '--version' ? result({ stdout: `${version} (Claude Code)` }) : args[0] === '--help' ? result({ stdout: HELP }) : result({ stdout: '[]' });

describe('the checkup', () => {
  it('fails the version check for an older claude, names the minimum, and passes for the minimum', async () => {
    const old = await runCheckup({ run: claudeAt('2.1.300'), timeoutMs: 1000, limits: null, transcripts: null });
    const check = old.checks.find((c) => c.surface === CLAUDE_VERSION_CHECK);
    assert.equal(check?.ok, false);
    assert.match(check?.detail ?? '', /2\.1\.300/);
    assert.ok(check?.detail.includes(MIN_CLAUDE_VERSION));

    const current = await runCheckup({ run: claudeAt(MIN_CLAUDE_VERSION), timeoutMs: 1000, limits: null, transcripts: null });
    assert.equal(current.checks.find((c) => c.surface === CLAUDE_VERSION_CHECK)?.ok, true);
  });

  it('a claude newer than the recorded --help is not a problem: its flag and command checks are "not checked", worded calmly, and the line Health says is that it works', async () => {
    const newer = await runCheckup({ run: claudeAt('2.1.999'), timeoutMs: 1000, limits: null, transcripts: null });
    const unchecked = newer.checks.filter((c) => c.surface.startsWith('Flags:') || c.surface.startsWith('Commands:'));
    assert.equal(unchecked.length, 2);
    for (const c of unchecked) {
      assert.equal(c.ok, null, c.surface);
      assert.match(c.detail, /is newer than .*Nothing is known to have changed/, c.surface);
      assert.doesNotMatch(c.detail, /outside/, c.surface);
    }
    assert.equal(newer.checks.some((c) => c.ok === false && c.surface.startsWith('Flags:')), false);
    // The report carries the review-isolation advice the page shows under Details (the checkup never runs that check).
    assert.match(newer.isolation ?? '', /npm run check:review-isolation/);
  });

  it('leaves the version check open when claude gave no version (claude --version already fails then)', async () => {
    const none: Runner = async () => result({ code: null, spawnError: 'spawn claude ENOENT' });
    const report = await runCheckup({ run: none, timeoutMs: 1000, limits: null, transcripts: null });
    assert.equal(report.checks.find((c) => c.surface === CLAUDE_VERSION_CHECK)?.ok, null);
  });
});

describe('warnIfClaudeOld (server start)', () => {
  it('logs one warning for an older claude and starts nothing else', async () => {
    const lines: string[] = [];
    await warnIfClaudeOld(claudeAt('2.1.300'), (line) => lines.push(line));
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /2\.1\.300/);
  });

  it('says nothing for a current claude, or when claude cannot be run', async () => {
    const lines: string[] = [];
    await warnIfClaudeOld(claudeAt(MIN_CLAUDE_VERSION), (line) => lines.push(line));
    await warnIfClaudeOld(async () => result({ code: null, spawnError: 'spawn claude ENOENT' }), (line) => lines.push(line));
    assert.deepEqual(lines, []);
  });
});

describe('Calls for you for an older claude', () => {
  const needs = async (version: string) => {
    const checkup = await runCheckup({ run: claudeAt(version), timeoutMs: 1000, limits: null, transcripts: null });
    const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
    return buildState({
      roots: [],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap({ sessions: [], skipped: 0 }),
      mcp: snap({ servers: [], unparsed: [] }),
      findings: snap(null),
      tokensSource: snap(null),
      packages: { status: () => null, queue: { running: 0, queued: 0 } } as unknown as PackageChecker,
      orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
      terminals: [],
      fleet: { maxBackground: 4, busy: false },
      limits: { fiveHour: null, sevenDay: null, readAt: null },
      pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
      settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
      setup: null,
      checkup,
      tokens: null,
      guardrails: { file: '', max: 40, items: [] },
      operator: 'Ada',
    } as StateInputs).needsYou;
  };

  it('is one claude-old entry, apart from the entry for changed surfaces', async () => {
    const entries = (await needs('2.1.300')).filter((n) => n.kind === 'claude-old' || n.kind === 'checkup');
    assert.deepEqual(entries, [{ kind: 'claude-old', version: '2.1.300', minimum: MIN_CLAUDE_VERSION, weight: 'informational' }]);
  });

  it('is absent for a current claude', async () => {
    assert.deepEqual((await needs(MIN_CLAUDE_VERSION)).filter((n) => n.kind === 'claude-old' || n.kind === 'checkup'), []);
  });
});
