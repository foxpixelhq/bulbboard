// Claude Code turns background sessions off (`claude agents`, `--bg`, `/background`) with the
// disableAgentView setting, in any settings file and enforceable through managed settings, or with
// CLAUDE_CODE_DISABLE_AGENT_VIEW (docs: settings-reference, env-vars, agent-view). Bulbboard then showed
// an empty list as if no session ran. It says why instead: in `bulbboard sessions`, Calls for you, Health
// and the checkup.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AGENT_VIEW_CHECK, type AgentViewInputs, agentViewOff } from '../src/agentView.ts';
import { runCheckup } from '../src/checkup.ts';
import type { Runner } from '../src/run.ts';
import { claudeProblem, fetchSessions } from '../src/sources/claude.ts';
import type { PackageChecker } from '../src/sources/packages.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { result, scratch } from './helpers.ts';

/** A made-up home and managed settings folder; the real ~/.claude and /Library are never read. */
function places(): AgentViewInputs & { write: (file: string, value: unknown) => void } {
  const root = scratch(null, 'agent-view');
  const home = path.join(root, 'home');
  const managedDir = path.join(root, 'managed');
  const write = (file: string, value: unknown) => {
    const full = file.startsWith('~/') ? path.join(home, file.slice(2)) : path.join(managedDir, file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, typeof value === 'string' ? value : JSON.stringify(value));
  };
  return { home, managedDir, env: {}, write };
}

describe('finding out whether Claude Code has background sessions turned off', () => {
  it('is on with no settings and no variable, and with unreadable settings files', async () => {
    const p = places();
    assert.equal(await agentViewOff(p), null);
    p.write('~/.claude/settings.json', '{ not json');
    assert.equal(await agentViewOff(p), null);
  });

  it('is off through the user settings, naming the file', async () => {
    const p = places();
    p.write('~/.claude/settings.json', { disableAgentView: true });
    const off = await agentViewOff(p);
    assert.equal(off?.managed, false);
    assert.match(off?.where ?? '', /disableAgentView is true in ~\/\.claude\/settings\.json/);
  });

  it('is off through CLAUDE_CODE_DISABLE_AGENT_VIEW, in the environment or a settings env block, with any on-value', async () => {
    const p = places();
    for (const value of ['1', 'true', 'YES', 'on']) {
      const off = await agentViewOff({ ...p, env: { CLAUDE_CODE_DISABLE_AGENT_VIEW: value } });
      assert.match(off?.where ?? '', /CLAUDE_CODE_DISABLE_AGENT_VIEW/, value);
    }
    assert.equal(await agentViewOff({ ...p, env: { CLAUDE_CODE_DISABLE_AGENT_VIEW: '0' } }), null, '0 leaves it on');
    p.write('~/.claude/settings.json', { env: { CLAUDE_CODE_DISABLE_AGENT_VIEW: '1' } });
    assert.match((await agentViewOff(p))?.where ?? '', /env in ~\/\.claude\/settings\.json/);
  });

  it('follows Claude Code’s order: local settings over user settings, managed settings over both', async () => {
    const p = places();
    p.write('~/.claude/settings.json', { disableAgentView: true });
    p.write('~/.claude/settings.local.json', { disableAgentView: false });
    assert.equal(await agentViewOff(p), null, 'the local file turns it back on');
    p.write('managed-settings.d/50-agents.json', { disableAgentView: true });
    const off = await agentViewOff(p);
    assert.equal(off?.managed, true, 'an administrator’s policy wins');
    assert.match(off?.where ?? '', /managed settings/);
  });
});

describe('with background sessions turned off', () => {
  const offInputs = () => {
    const p = places();
    p.write('~/.claude/settings.json', { disableAgentView: true });
    return p;
  };

  it('the sessions read runs no claude agents and says why, as a Claude Code problem', async () => {
    const calls: string[][] = [];
    const run: Runner = async (_c, args) => (calls.push(args), result({ stdout: '[]' }));
    const p = offInputs();
    const failed = await fetchSessions(run, 1000, { agentView: p }).then(
      () => null,
      (err: Error) => err.message,
    );
    assert.deepEqual(calls, [], 'claude agents is not run: Claude Code turned it off');
    assert.match(failed ?? '', /^Background sessions are turned off in Claude Code: disableAgentView is true in ~\/\.claude\/settings\.json/);
    assert.equal(claudeProblem(failed), failed, 'bulbboard sessions prints it, and the empty list is not "Reading your sessions…"');
  });

  it('Calls for you has one entry, Health a line, and the checkup a failed check without a second Needs-you entry', async () => {
    const p = offInputs();
    const run: Runner = async (_c, args) => result({ stdout: args[0] === '--version' ? '2.1.325 (Claude Code)' : args[0] === 'agents' ? '[]' : '' });
    const checkup = await runCheckup({ run, timeoutMs: 1000, limits: null, transcripts: null, agentView: p });
    const check = checkup.checks.find((c) => c.surface === AGENT_VIEW_CHECK);
    assert.equal(check?.ok, false);
    assert.match(check?.detail ?? '', /disableAgentView is true in ~\/\.claude\/settings\.json/);

    const message = await fetchSessions(run, 1000, { agentView: p }).catch((err: Error) => err.message);
    const snap = <T>(data: T, error: string | null = null) => ({ data, updatedAt: error ? null : 1, attemptedAt: 1, error, running: false });
    const state = await buildState({
      roots: [],
      repos: snap([]),
      hiddenRepos: [],
      sessions: snap(null, message as string),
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
    } as unknown as StateInputs);
    const entries = state.needsYou.filter((n) => n.kind === 'agent-view-off' || (n.kind === 'checkup' && n.failed.includes(AGENT_VIEW_CHECK)));
    assert.equal(entries.length, 1, JSON.stringify(entries));
    assert.equal(entries[0]?.kind, 'agent-view-off');
    assert.match(JSON.stringify(entries[0]), /disableAgentView is true in ~\/\.claude\/settings\.json/);
    assert.equal(state.needsYou[0]?.kind, 'agent-view-off', 'first: it explains the empty list');
    assert.ok(state.warnings.some((w) => w.startsWith('Background sessions are turned off in Claude Code')), 'a line on Health');
    assert.notEqual(state.sources.sessions.updatedAt, null, 'the list is read as empty with the reason, not left at "Reading your sessions…"');
  });
});
