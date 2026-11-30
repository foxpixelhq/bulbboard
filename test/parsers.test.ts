import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseAgents } from '../src/parsers/agents.ts';
import { parseMcpList } from '../src/parsers/mcp.ts';
import { NpmError, bumpOf, parseNpmOutdated } from '../src/parsers/outdated.ts';
import { parseGitStatusV2 } from '../src/parsers/git.ts';
import { ParseError } from '../src/parsers/errors.ts';
import { UntrustedWorkspaceError, parseBackgroundStart } from '../src/parsers/background.ts';
import { parseRemove } from '../src/parsers/remove.ts';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('parseAgents', () => {
  it('reads the recorded claude agents --json output', () => {
    const { sessions, skipped } = parseAgents(fixture('claude-agents.recorded.json'));
    assert.equal(sessions.length, 5);
    assert.equal(skipped, 0);
    assert.deepEqual(sessions[1], {
      sessionId: '0a000002-2222-4222-8222-000000000002',
      id: null,
      name: 'storefront-1',
      cwd: '/Users/ada/code/storefront',
      kind: 'interactive',
      status: 'busy',
      state: null,
      waitingFor: null,
      activity: 'busy',
      live: true,
      pid: 41002,
      startedAt: 1790000000002,
    });
    assert.equal(sessions[0]?.activity, 'idle');
  });

  it('reads a recorded live background session', () => {
    const { sessions } = parseAgents(fixture('claude-agents.background.recorded.json'));
    assert.deepEqual(
      sessions.map((s) => [s.kind, s.id, s.status, s.state, s.activity, s.live]),
      [
        ['background', 'b1c2d3e4', 'idle', 'done', 'idle', true],
        ['interactive', null, 'idle', null, 'idle', true],
      ],
    );
  });

  it('counts a background session whose turn is done but which is still busy as working', () => {
    // As claude agents reported the orchestrator while it worked.
    const entry = {
      pid: 2205,
      id: '5e1f0a77',
      cwd: '/Users/ada/.config/bulbboard/orchestrator',
      kind: 'background',
      startedAt: 1,
      sessionId: '5e1f0a77-4c1e-4d2a-9b7f-5e1f0a775e1f',
      name: 'bulbboard-orchestrator',
      status: 'busy',
      state: 'done',
    };
    const [session] = parseAgents(JSON.stringify([entry])).sessions;
    assert.equal(session?.activity, 'busy');
    assert.equal(session?.live, true);
  });

  it('marks a recorded stopped background session (no process) as stopped', () => {
    const [session] = parseAgents(fixture('claude-agents.all-stopped.recorded.json')).sessions;
    assert.equal(session?.live, false);
    assert.equal(session?.activity, 'stopped');
    assert.equal(session?.status, 'done');
  });

  it('lets a waiting state win, keeps unknown values visible and skips entries without an id or cwd', () => {
    const { sessions, skipped } = parseAgents(fixture('claude-agents.synthetic.json'));
    assert.equal(skipped, 1);
    assert.deepEqual(
      sessions.map((s) => [s.kind, s.status, s.activity, s.live, s.name]),
      [
        ['background', 'idle', 'waiting', true, 'web-app-worker'],
        ['interactive', 'busy', 'busy', true, null],
        ['unknown', 'drifting', 'unknown', true, 'api-remote'],
        ['background', 'done', 'stopped', false, 'api-finished'],
      ],
    );
  });

  it('refuses output that is not a JSON array', () => {
    assert.throws(() => parseAgents('Error: not logged in'), ParseError);
    assert.throws(() => parseAgents('{"sessions": []}'), /expected a JSON array/);
  });
});

describe('parseBackgroundStart', () => {
  it('reads the id and name from recorded claude --bg output', () => {
    assert.deepEqual(parseBackgroundStart(fixture('claude-bg-start.recorded.txt')), { id: 'b1c2d3e4', name: 'fixture-ada-ready' });
    assert.deepEqual(parseBackgroundStart(fixture('claude-bg-start.2.1.331.recorded.txt')), { id: 'e7d1a5c3', name: 'fixture-ada-probe' });
  });

  // Printed literally by the docs (https://code.claude.com/docs/en/agent-view, "Name a background session"):
  // the first start may print a service line above, and the commands for managing the session follow.
  it('reads the output the Claude Code docs show, with or without the line about the background service', () => {
    const shown = 'backgrounded · 7c5dcf5d · flaky-test-fix\n  claude agents             list sessions\n  claude attach 7c5dcf5d    open in this terminal\n  claude logs 7c5dcf5d      show recent output\n  claude stop 7c5dcf5d      stop this session\n';
    for (const output of [shown, `Starting background service…\n${shown}`]) {
      assert.deepEqual(parseBackgroundStart(output), { id: '7c5dcf5d', name: 'flaky-test-fix' });
    }
  });

  it('drops the note printed after the name of a session started without a prompt', () => {
    assert.deepEqual(parseBackgroundStart('backgrounded · a1b2c3d4 · storefront-1 (idle — send a prompt to start)\n'), {
      id: 'a1b2c3d4',
      name: 'storefront-1',
    });
  });

  it('falls back to the attach hint', () => {
    assert.deepEqual(parseBackgroundStart('  claude attach 0cc8dae3    open in this terminal\n'), { id: '0cc8dae3', name: null });
  });

  it('turns the recorded trust refusal into its own error', () => {
    assert.throws(
      () => parseBackgroundStart(fixture('claude-bg-untrusted.recorded.txt')),
      (err: unknown) => err instanceof UntrustedWorkspaceError && /accept the trust prompt/.test(err.message),
    );
  });

  it('refuses output without an id', () => {
    assert.throws(() => parseBackgroundStart('Something changed\n'), ParseError);
  });
});

describe('parseRemove', () => {
  it('reads a removal, and the worktree Claude Code deleted with it, from recorded claude rm output', () => {
    // The sample from 2.1.316 and the recording from 2.1.331 (a real throwaway session, its folder made up).
    for (const [file, worktree] of [
      ['claude-rm.recorded.txt', 'fix-login'],
      ['claude-rm.2.1.331.recorded.txt', 'checkout-copy'],
    ] as const) {
      assert.deepEqual(parseRemove(fixture(file)), { removed: true, worktree: `/Users/ada/code/storefront/.claude/worktrees/${worktree}` }, file);
    }
    assert.deepEqual(parseRemove('removed e2f74516\n'), { removed: true, worktree: null });
  });

  it('reads a refusal: the worktree that was kept and why, without the CLI ways to discard it', () => {
    // 2.1.331 says "remove the session from 'claude agents'" where 2.1.316 said "delete": the reason is the same.
    for (const file of ['claude-rm-kept.recorded.txt', 'claude-rm-kept.2.1.331.recorded.txt']) {
      assert.deepEqual(
        parseRemove(fixture(file)),
        {
          removed: false,
          worktree: '/Users/ada/code/storefront/.claude/worktrees/checkout-copy',
          reason: 'The worktree has uncommitted changes. Deleting it would lose them.',
        },
        file,
      );
    }
  });

  it('reads an unpushed-commits refusal, whose reason starts with a number, without the command that discards them', () => {
    const outcome = parseRemove(fixture('claude-rm-unpushed.recorded.txt'));
    assert.deepEqual(outcome, {
      removed: false,
      worktree: '/Users/ada/code/storefront/.claude/worktrees/checkout-totals',
      reason: '1 unpushed commit on “worktree-checkout-totals”: 4ee8e3f “probe”. It exists on no remote, so deleting the worktree would lose it.',
    });
  });

  it('refuses output that says neither', () => {
    assert.throws(() => parseRemove('error: no such session\n'), ParseError);
  });
});

describe('parseMcpList', () => {
  it('reads the recorded claude mcp list output', () => {
    const { servers, unparsed } = parseMcpList(fixture('claude-mcp-list.recorded.txt'));
    assert.deepEqual(unparsed, []);
    assert.deepEqual(
      servers.map((s) => [s.name, s.transport, s.origin, s.health]),
      [
        ['docs', 'stdio', 'local', 'connected'],
        ['tickets', 'stdio', 'local', 'connected'],
        ['search', 'http', 'local', 'failed'],
      ],
    );
    assert.deepEqual(servers[0], {
      name: 'docs',
      target: 'node /Users/ada/mcp/demo-server.mjs docs',
      transport: 'stdio',
      origin: 'local',
      health: 'connected',
      statusText: 'Connected',
      npmPackage: null,
    });
    assert.equal(servers[2]?.target, 'http://127.0.0.1:9/mcp', 'the (HTTP) suffix is not part of the target');
    assert.match(servers[2]!.statusText, /^Failed to connect/);
  });

  it('maps auth, failure, stdio packages and unknown states', () => {
    const { servers } = parseMcpList(fixture('claude-mcp-list.synthetic.txt'));
    assert.deepEqual(
      servers.map((s) => [s.name, s.transport, s.health, s.npmPackage]),
      [
        ['claude.ai Slack', 'http', 'needs-auth', null],
        ['claude.ai Atlassian', 'sse', 'needs-auth', null],
        ['plugin:github:github', 'http', 'failed', null],
        ['playwright', 'stdio', 'connected', '@playwright/mcp@latest'],
        ['pinned', 'stdio', 'connected', '@modelcontextprotocol/server-filesystem@2026.1.14'],
        ['fetch', 'stdio', 'connected', null],
        ['odd-one', 'http', 'unknown', null],
      ],
    );
    assert.equal(servers[2]?.statusText, 'Failed to connect');
    assert.equal(servers[6]?.statusText, 'Reticulating splines');
  });

  // The statuses beyond the three in the first line of https://code.claude.com/docs/en/mcp ("claude mcp list"
  // section): they are servers, none is a failure or a sign-in, and the status text keeps what Claude Code said.
  it('reads the statuses the docs list for a server not yet approved, disabled or blocked by policy', () => {
    const lines: Array<[string, string]> = [
      ['⏸ Pending approval (run `claude` to approve)', 'Pending approval (run `claude` to approve)'],
      ['⊘ Disabled for this project (re-enable via /mcp)', 'Disabled for this project (re-enable via /mcp)'],
      ['✘ Blocked by enterprise managed policy', 'Blocked by enterprise managed policy'],
    ];
    for (const [status, text] of lines) {
      const { servers, unparsed } = parseMcpList(`team: https://mcp.example.com/mcp (HTTP) - ${status}\n`);
      assert.deepEqual(unparsed, [], status);
      assert.deepEqual(servers.map((s) => [s.name, s.transport, s.health, s.statusText]), [['team', 'http', 'unknown', text]], status);
    }
  });

  it('tells a server a plugin brings, one from claude.ai and a local one apart', () => {
    const { servers } = parseMcpList(fixture('claude-mcp-list.synthetic.txt'));
    assert.deepEqual(
      servers.slice(0, 4).map((s) => [s.name, s.origin]),
      [
        ['claude.ai Slack', 'claude.ai'],
        ['claude.ai Atlassian', 'claude.ai'],
        ['plugin:github:github', 'plugin'],
        ['playwright', 'local'],
      ],
    );
  });

  it('treats an empty configuration as no servers', () => {
    assert.deepEqual(parseMcpList('No MCP servers configured. Use `claude mcp add` to add a server.\n'), {
      servers: [],
      unparsed: [],
    });
  });

  it('refuses output with no recognisable server line', () => {
    assert.throws(() => parseMcpList('Something new\nentirely\n'), ParseError);
  });

  it('keeps lines it could not read next to the ones it could', () => {
    const { servers, unparsed } = parseMcpList('a: https://a.test/mcp - ✔ Connected\n=== new footer ===\n');
    assert.equal(servers.length, 1);
    assert.deepEqual(unparsed, ['=== new footer ===']);
  });
});

describe('parseNpmOutdated', () => {
  it('reads the recorded npm outdated --json output, largest bumps first', () => {
    const raw = fixture('npm-outdated.recorded.json');
    const packages = parseNpmOutdated(raw);
    const entries = JSON.parse(raw) as Record<string, { current: string; wanted: string; latest: string; dependent: string }>;
    assert.equal(packages.length, Object.keys(entries).length);
    const rank = { major: 0, minor: 1, patch: 2 } as Record<string, number>;
    assert.ok(packages.every((p, i) => i === 0 || rank[packages[i - 1]!.bump]! <= rank[p.bump]!), 'major, then minor, then patch');
    assert.deepEqual([...new Set(packages.map((p) => p.bump))], ['major', 'minor', 'patch'], 'the recording pins one of each');
    const first = packages[0]!;
    const { current, wanted, latest, dependent } = entries[first.name]!;
    assert.deepEqual(first, { name: first.name, current, wanted, latest, dependent, bump: 'major' });
    assert.equal(dependent, 'storefront');
  });

  it('flattens workspace arrays and labels odd entries', () => {
    const packages = parseNpmOutdated(fixture('npm-outdated.synthetic.json'));
    assert.deepEqual(
      packages.map((p) => [p.name, p.dependent, p.bump]),
      [
        ['zod', 'web-app', 'major'],
        ['zod', 'ui', 'major'],
        ['my-fork', 'web-app', 'other'],
        ['left-pad', 'web-app', 'not-installed'],
      ],
    );
  });

  it('treats empty output as nothing outdated', () => {
    assert.deepEqual(parseNpmOutdated(''), []);
    assert.deepEqual(parseNpmOutdated('{}\n'), []);
  });

  it('surfaces the npm error summary', () => {
    assert.throws(
      () => parseNpmOutdated(fixture('npm-outdated.error.synthetic.json')),
      (err: unknown) => err instanceof NpmError && err.code === 'ENOTFOUND' && /registry\.npmjs\.org/.test(err.message),
    );
  });

  it('does not mistake a package called "error" for an npm error', () => {
    const packages = parseNpmOutdated('{"error":{"current":"1.0.0","wanted":"1.0.0","latest":"2.0.0"}}');
    assert.equal(packages[0]?.name, 'error');
  });
});

describe('bumpOf', () => {
  it('compares numerically and ignores downgrades', () => {
    assert.equal(bumpOf('1.9.0', '1.10.0'), 'minor');
    assert.equal(bumpOf('2.0.0', '1.9.0'), 'other');
    assert.equal(bumpOf('1.2.3-beta.1', '1.2.4'), 'patch');
    assert.equal(bumpOf('1.0.0', null), 'other');
    assert.equal(bumpOf(null, '1.0.0'), 'not-installed');
  });
});

describe('parseGitStatusV2', () => {
  it('reads branch, upstream and change counts', () => {
    assert.deepEqual(parseGitStatusV2(fixture('git-status-v2.upstream.recorded.txt')), {
      branch: 'main',
      detached: false,
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      changed: 1,
      untracked: 2,
    });
  });

  it('reads a branch without an upstream', () => {
    assert.deepEqual(parseGitStatusV2(fixture('git-status-v2.no-upstream.recorded.txt')), {
      branch: 'difference-engine-notes',
      detached: false,
      upstream: null,
      ahead: null,
      behind: null,
      changed: 0,
      untracked: 2,
    });
  });

  it('reads a detached head and conflicts', () => {
    const status = parseGitStatusV2(
      '# branch.oid abc\n# branch.head (detached)\n2 R. N... 100644 100644 100644 a b R100 new\told\nu UU N... 1 2 3 4 a b c f\n',
    );
    assert.equal(status.detached, true);
    assert.equal(status.branch, null);
    assert.equal(status.changed, 2);
  });

  it('refuses output without a branch header', () => {
    assert.throws(() => parseGitStatusV2('?? file\n'), ParseError);
  });
});
