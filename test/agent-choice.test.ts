// The agent Bulbboard drives: only Claude Code for now, the others shown honestly as planned. The
// `agent` setting, what setup and the checkup report of it, the cards the setup guide draws from the
// setup report, and `npm run setup --agent`. Nothing here touches the real ~/.claude or
// ~/.config/bulbboard: every home is a scratch folder, and PATH is one of ours.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { AGENTS, agentCards, parseAgentArg } from '../src/agentChoice.ts';
import { runCheckup } from '../src/checkup.ts';
import type { Runner } from '../src/run.ts';
import { SETTINGS, SettingsStore, settingProblem } from '../src/settings.ts';
import { readSetup } from '../src/setup.ts';
import { result, scratch } from './helpers.ts';

const root = path.resolve(import.meta.dirname, '..');

/** A PATH folder with an executable for each name, and the commands a runner was asked to run. */
function pathWith(...programs: string[]): string {
  const dir = scratch(null, 'agent-path');
  for (const name of programs) {
    writeFileSync(path.join(dir, name), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(dir, name), 0o755);
  }
  return dir;
}

describe('the agent setting', () => {
  it('is a choice in Sessions, next to Model and Effort, that only takes claude and defaults to it', () => {
    assert.equal(SETTINGS.agent.kind, 'choice');
    assert.equal(SETTINGS.agent.group, 'sessions');
    assert.equal(SETTINGS.agent.default, 'claude');
    assert.deepEqual(SETTINGS.agent.options.map((o) => o.value), ['claude']);
    const keys = Object.keys(SETTINGS);
    assert.equal(keys.indexOf('defaultModel') - keys.indexOf('agent'), 1, 'right before Model, which is right before Effort');
    assert.equal(settingProblem('agent', 'claude'), null);
    for (const other of ['codex', 'gpt', 'opencode', '']) assert.match(settingProblem('agent', other) ?? '', /listed choices/, other);
    assert.match(SETTINGS.agent.help, /planned, not supported/);
  });

  it('refuses to save another agent and leaves the file as it was', async () => {
    const file = path.join(scratch(null, 'agent-setting'), 'settings.json');
    const store = await SettingsStore.load(file, {});
    assert.equal(store.get('agent'), 'claude');
    const refused = await store.update({ agent: 'codex' });
    assert.equal(refused.ok, false);
    assert.equal(store.get('agent'), 'claude');
    assert.deepEqual(readdirSync(path.dirname(file)), [], 'nothing was written');
    assert.deepEqual(await store.update({ agent: 'claude' }), { ok: true });
    assert.equal(store.report().values.agent, 'claude');
  });

  it('ignores another agent in the file, with the reason, and keeps working on Claude', async () => {
    const dir = scratch(null, 'agent-file');
    const file = path.join(dir, 'settings.json');
    writeFileSync(file, JSON.stringify({ agent: 'codex', port: 4748 }));
    const store = await SettingsStore.load(file, {});
    assert.equal(store.get('agent'), 'claude');
    assert.equal(store.get('port'), 4748, 'the rest of the file still counts');
    assert.ok(store.report().problems.some((p) => /Agent must be one of the listed choices/.test(p)));
  });
});

describe('the agent cards', () => {
  it('lists Claude as the only supported agent, and every other one as planned, with the program it would run', () => {
    assert.deepEqual(AGENTS.filter((a) => a.supported).map((a) => a.id), ['claude']);
    assert.ok(AGENTS.some((a) => a.id === 'codex' && a.program === 'codex' && !a.supported), 'ChatGPT / OpenAI (Codex) is there, planned');
  });

  it('says whether the program is on PATH by looking at PATH only, never by running it', () => {
    const marker = path.join(scratch(null, 'agent-ran'), 'ran');
    const dir = scratch(null, 'agent-path-sh');
    writeFileSync(path.join(dir, 'codex'), `#!/bin/sh\ntouch ${marker}\n`);
    chmodSync(path.join(dir, 'codex'), 0o755);
    const cards = agentCards({ PATH: dir });
    assert.equal(cards.find((c) => c.id === 'codex')?.onPath, true);
    assert.equal(cards.find((c) => c.id === 'opencode')?.onPath, false);
    assert.deepEqual(readdirSync(path.dirname(marker)), [], 'codex was not started');
  });
});

describe('setup and the checkup say which agent they are for', () => {
  const runs: string[] = [];
  const run: Runner = async (command, args) => {
    runs.push([command, ...args].join(' '));
    return result({ stdout: command === 'git' ? 'git version 2.50.1' : command === 'claude' && args[0] === 'auth' ? '{"loggedIn":true}' : '2.3.0 (Claude Code)' });
  };

  it('the setup report names the agent and carries a card for each, running only claude and git', async () => {
    runs.length = 0;
    const home = scratch(null, 'agent-home');
    const report = await readSetup(run, home, { PATH: pathWith('codex') });
    assert.equal(report.agent, 'claude');
    assert.deepEqual(report.agents.map((a) => [a.id, a.supported, a.onPath]), [['claude', true, false], ['codex', false, true], ['opencode', false, false]]);
    assert.deepEqual(runs.sort(), ['claude --version', 'claude auth status --json', 'git --version'], 'a planned agent is never started, not even for --version');
    assert.deepEqual(readdirSync(home), [], 'and nothing was written to the home');
  });

  it('the checkup report names the agent', async () => {
    const report = await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null });
    assert.equal(report.agent, 'claude');
    assert.equal((await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null, agent: 'claude' })).agent, 'claude');
  });
});

describe('--agent for npm run setup', () => {
  it('takes claude, as two words or with =, and hands the other options on', () => {
    assert.deepEqual(parseAgentArg([]), { ok: true, agent: 'claude', rest: [] });
    assert.deepEqual(parseAgentArg(['--agent', 'claude', '--dry-run']), { ok: true, agent: 'claude', rest: ['--dry-run'] });
    assert.deepEqual(parseAgentArg(['--yes', '--agent=claude']), { ok: true, agent: 'claude', rest: ['--yes'] });
  });

  it('says plainly that Codex and the others are planned, not supported', () => {
    for (const name of ['codex', 'Codex', 'opencode']) {
      const parsed = parseAgentArg(['--agent', name]);
      assert.equal(parsed.ok, false, name);
      if (!parsed.ok) {
        assert.match(parsed.message, /planned, not supported yet/, name);
        assert.match(parsed.message, /Nothing was changed/, name);
        assert.match(parsed.message, /--agent claude/, 'and what to run instead');
      }
    }
    const codex = parseAgentArg(['--agent=codex']);
    assert.ok(!codex.ok && /^Codex is planned, not supported yet/.test(codex.message));
  });

  it('refuses a name it does not know, and a missing one, listing what it does', () => {
    const unknown = parseAgentArg(['--agent', 'gpt-9']);
    assert.ok(!unknown.ok && /Unknown agent "gpt-9"/.test(unknown.message) && /claude/.test(unknown.message) && /codex/.test(unknown.message));
    for (const argv of [['--agent'], ['--agent=']]) {
      const missing = parseAgentArg(argv);
      assert.ok(!missing.ok && /--agent needs a name/.test(missing.message), argv.join(' '));
    }
    const flag = parseAgentArg(['--agent', '--dry-run']);
    assert.ok(!flag.ok && /--agent needs a name/.test(flag.message), 'a flag is not an agent name');
  });

  it('the script stops on --agent codex before it reads or writes anything, so the home stays empty', () => {
    const home = scratch(null, 'agent-setup-home');
    const out = spawnSync(process.execPath, [path.join(root, 'scripts', 'setup.ts'), '--agent', 'codex', '--yes'], {
      env: { PATH: process.env.PATH ?? '', HOME: home },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /Codex is planned, not supported yet/);
    assert.equal(out.stdout, '', 'no plan of changes was printed');
    assert.deepEqual(readdirSync(home), [], 'no file or folder was made');
  });

  it('the script still rejects an option it does not know, as before', () => {
    const home = scratch(null, 'agent-setup-home2');
    mkdirSync(home, { recursive: true });
    const out = spawnSync(process.execPath, [path.join(root, 'scripts', 'setup.ts'), '--agnet', 'claude'], {
      env: { PATH: process.env.PATH ?? '', HOME: home },
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(out.status, 2);
    assert.match(out.stderr, /Unknown option --agnet/);
  });
});
