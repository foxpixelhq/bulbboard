// Claude Code reads options placed before `attach`, `logs`, `stop` or `rm` as a prompt and starts a new
// session instead (its CHANGELOG; a research run once started real sessions that way with
// `claude <subcommand> --help` through a pipe). So the subcommand is always the first argument. This drives
// every place Bulbboard builds a claude command line, with recording fakes, and fails if one puts an
// option before its subcommand. A new file that runs claude fails the last test until it is driven here.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheckup } from '../src/checkup.ts';
import { warnIfClaudeOld } from '../src/claudeVersion.ts';
import { runLawCheck } from '../src/lawProof.ts';
import { SessionControl } from '../src/control.ts';
import type { Session } from '../src/parsers/agents.ts';
import type { PtyFactory } from '../src/pty.ts';
import type { Runner } from '../src/run.ts';
import { readSetup } from '../src/setup.ts';
import { fetchMcp, fetchSessions } from '../src/sources/claude.ts';
import { TerminalManager } from '../src/terminals.ts';
import { background, fakePtys, result, scratch } from './helpers.ts';

/** Claude Code's subcommands (`claude --help`, Commands:). */
const SUBCOMMANDS = new Set(['agents', 'attach', 'logs', 'stop', 'rm', 'respawn', 'daemon', 'mcp', 'auth', 'plugin', 'update', 'doctor', 'install', 'config', 'setup-token']);

/**
 * Why an argv is wrong, or null: a subcommand must be the first argument; an argv that starts with an
 * option (`--bg …`, `--version`) names no subcommand before `--`, after which the prompt follows.
 */
export function optionBeforeSubcommand(argv: string[]): string | null {
  const end = argv.includes('--') ? argv.indexOf('--') : argv.length;
  const at = argv.slice(0, end).findIndex((a, i) => SUBCOMMANDS.has(a) && i > 0);
  if (at > 0 && !SUBCOMMANDS.has(argv[0]!)) return `"${argv[at]}" comes after ${JSON.stringify(argv.slice(0, at))}`;
  if (at > 0 && SUBCOMMANDS.has(argv[0]!) && argv[0] !== 'mcp' && argv[0] !== 'auth') return `a second subcommand "${argv[at]}"`;
  return null;
}

const ID = 'abcd1234';
const SID = `${ID}-0000-4000-8000-000000000000`;

function recording() {
  const argvs: string[][] = [];
  const run: Runner = async (command, args) => {
    if (command === 'claude') argvs.push(args);
    if (command === 'ps') return result({ stdout: 'claude\n' });
    if (args[0] === 'agents') return result({ stdout: JSON.stringify([{ pid: 1, id: ID, cwd: '/code/app', kind: 'background', sessionId: SID, status: 'idle', state: 'done' }]) });
    if (args[0] === '--version') return result({ stdout: '2.1.325 (Claude Code)' });
    if (args[0] === 'rm') return result({ stdout: `removed ${ID}\n` });
    if (args[0] === '--bg') return result({ stdout: 'backgrounded · 0cc8dae3 · app\n' });
    return result({ stdout: '' });
  };
  const ptys = fakePtys((pty) => pty.emit('❯ '));
  const spawn: PtyFactory = (file, args, options) => {
    if (file === 'claude') argvs.push(args);
    return ptys.spawn(file, args, options);
  };
  return { run, spawn, argvs };
}

describe('every claude command line Bulbboard builds names its subcommand first', () => {
  it('sessions, MCP, setup, checkup, version, session control and terminals', async (t) => {
    const { run, spawn, argvs } = recording();
    await fetchSessions(run, 1000);
    await fetchMcp(run, 1000).catch(() => {});
    await readSetup(run, scratch(t, 'argv'), {});
    await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null });
    await warnIfClaudeOld(run, () => {});
    // The law-research sandbox check (bulbboard law-check): `claude --version`, then one research session.
    await runLawCheck({ run, env: { PATH: '' } });

    const stopped: Session = background({ id: 'stopped1', sessionId: `stopped1-0000-4000-8000-000000000000`, name: 'old', live: false, pid: null, status: 'stopped', state: 'stopped', activity: 'stopped' });
    const idle: Session = background({ id: ID, sessionId: SID, name: 'app', status: 'idle', state: 'done', activity: 'idle' });
    const terminal: Session = { ...background({ id: null, sessionId: 'term0001-0000-4000-8000-000000000000', name: 'here', status: 'idle', activity: 'idle' }), kind: 'interactive', pid: 4242 };
    let alive = true;
    const control = new SessionControl({
      run,
      spawnPty: spawn,
      home: '/home/dev',
      timeoutMs: 1000,
      maxBackground: () => 9,
      sessions: () => [stopped, idle, terminal],
      isReserved: () => false,
      afterChange: () => {},
      typingTiming: { settleMs: 5, attachLimitMs: 200, finishLimitMs: 50 },
      processes: { alive: () => alive, terminate: () => void (alive = false) },
      resumeArgs: async () => ({ args: ['--settings', '/r/s.json'] }),
    });
    await control.start({ cwd: '/code/app', name: 'app', prompt: '-x go', model: 'opus', effort: 'high', env: { A: '1' }, extraArgs: ['--safe-mode'] });
    await control.send(ID, 'hello');
    await control.read(ID);
    await control.fleet('/reload-plugins');
    await control.stop(ID);
    await control.remove(ID);
    await control.wake('stopped1');
    alive = false;
    await control.switchModel(ID, 'sonnet', 'low');
    alive = true;
    await control.takeOver(terminal.sessionId, 'here-bg');

    const terminals = new TerminalManager({ spawn, max: () => 5, home: '/home/dev' });
    terminals.open({ kind: 'attach', target: ID, label: 'app' });
    terminals.open({ kind: 'auth', label: 'Sign in' } as Parameters<TerminalManager['open']>[0]);
    terminals.open({ kind: 'claude', cwd: '/code/app', label: 'app (claude)' });

    const firsts = new Set(argvs.map((a) => a[0] ?? '(none)'));
    for (const expected of ['agents', 'mcp', 'auth', '--version', '--bg', 'attach', 'logs', 'stop', 'rm']) {
      assert.ok(firsts.has(expected), `no command line starting with ${expected} was built: ${[...firsts].join(', ')}`);
    }
    assert.deepEqual(argvs.filter((a) => a.includes('--help') || a.includes('-h')), [], 'Bulbboard never runs claude --help: without a terminal it can start a model turn');
    const wrong = argvs.map((a) => [a, optionBeforeSubcommand(a)] as const).filter(([, why]) => why);
    assert.deepEqual(wrong, [], wrong.map(([a, why]) => `claude ${a.join(' ')}: ${why}`).join('\n'));
  });

  it('the rule itself: an option before attach, logs, stop or rm is caught', () => {
    assert.equal(optionBeforeSubcommand(['attach', ID]), null);
    assert.equal(optionBeforeSubcommand(['--bg', '-n', 'app', '--', 'please stop the logs']), null, 'words of the prompt after -- are not subcommands');
    assert.match(optionBeforeSubcommand(['--json', 'agents']) ?? '', /"agents" comes after/);
    assert.match(optionBeforeSubcommand(['--debug', 'logs', ID]) ?? '', /"logs" comes after/);
    assert.match(optionBeforeSubcommand(['-c', 'rm', ID]) ?? '', /"rm" comes after/);
  });

  it('covers every source file that runs claude', () => {
    const DRIVEN = new Set(['sources/claude.ts', 'setup.ts', 'checkup.ts', 'claudeVersion.ts', 'control.ts', 'terminals.ts', 'main.ts', 'setupCli.ts', 'lawProof.ts']);
    // setupCli.ts runs only `claude --version` (setup's check), the command line warnIfClaudeOld builds above.
    const src = fileURLToPath(new URL('../src', import.meta.url));
    const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    const running = files.filter((f) => /\b(?:run|spawn|spawnPty|#spawn|exec)\(\s*'claude'/.test(readFileSync(path.join(src, f), 'utf8')));
    assert.deepEqual(new Set(running.map((f) => f.split(path.sep).join('/'))), DRIVEN, 'a file that runs claude and is not driven above: drive it in the first test');
    // main.ts runs only `claude rm <id>` itself (for the access check); the rest goes through the modules above.
    const inMain = [...readFileSync(path.join(src, 'main.ts'), 'utf8').matchAll(/\brun\(\s*'claude',\s*\[\s*'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(inMain, ['rm']);
  });
});
