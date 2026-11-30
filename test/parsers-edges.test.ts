// Edges of the parsers that the recorded-output tests do not reach. Each case was found by
// scripts/mutation-check.ts: the code could be changed at that point and no test noticed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAgents } from '../src/parsers/agents.ts';
import { ParseError } from '../src/parsers/errors.ts';
import { parseGitStatusV2 } from '../src/parsers/git.ts';
import { parseMcpList } from '../src/parsers/mcp.ts';
import { parseNpmOutdated } from '../src/parsers/outdated.ts';
import { parseRemove } from '../src/parsers/remove.ts';

describe('parseAgents edges', () => {
  it('skips and counts an entry without a folder', () => {
    const { sessions, skipped } = parseAgents(JSON.stringify([{ sessionId: 's1', kind: 'interactive', status: 'idle' }]));
    assert.deepEqual(sessions, []);
    assert.equal(skipped, 1);
  });

  it('takes the activity from the state when there is no status, and reads "done" as idle', () => {
    const { sessions } = parseAgents(JSON.stringify([{ sessionId: 's1', cwd: '/c', kind: 'background', id: 'abc', state: 'done', pid: 5 }]));
    assert.equal(sessions[0]?.status, 'done');
    assert.equal(sessions[0]?.activity, 'idle');
  });

  it('turns an empty string into null and drops numbers that are not finite', () => {
    // 1e999 is valid JSON and parses to Infinity.
    const { sessions } = parseAgents('[{"sessionId":"s1","cwd":"/c","kind":"interactive","name":"","id":"","pid":1e999,"startedAt":1e999}]');
    assert.equal(sessions[0]?.name, null);
    assert.equal(sessions[0]?.id, null);
    assert.equal(sessions[0]?.pid, null);
    assert.equal(sessions[0]?.startedAt, null);
  });
});

describe('parseGitStatusV2 edges', () => {
  it('reads ahead and behind from their own numbers', () => {
    const status = parseGitStatusV2('# branch.oid abc\n# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -5\n');
    assert.equal(status.ahead, 2);
    assert.equal(status.behind, 5);
  });
});

describe('parseMcpList edges', () => {
  it('reads "Disconnected" as failed, not as connected', () => {
    const { servers } = parseMcpList('docs: https://example.com/mcp (HTTP) - ✗ Disconnected\n');
    assert.equal(servers[0]?.health, 'failed');
  });

  it('finds the package behind pnpm dlx', () => {
    const { servers } = parseMcpList('tool: pnpm dlx some-mcp-server --flag - ✓ Connected\n');
    assert.equal(servers[0]?.npmPackage, 'some-mcp-server');
  });
});

describe('parseNpmOutdated edges', () => {
  it('refuses JSON that is an array', () => {
    assert.throws(() => parseNpmOutdated('[]'), ParseError);
  });

  it('treats a package that is called "error" as a package', () => {
    const [pkg, ...rest] = parseNpmOutdated('{"error":{"current":"1.0.0","wanted":"1.0.0","latest":"2.0.0","code":"x","summary":"s"}}');
    assert.equal(rest.length, 0);
    assert.equal(pkg?.name, 'error');
    assert.equal(pkg?.bump, 'major');
  });

  it('orders packages with the same size of step by name', () => {
    const packages = parseNpmOutdated('{"zeta":{"current":"1.0.0","latest":"1.0.1"},"alpha":{"current":"1.0.0","latest":"1.0.2"}}');
    assert.deepEqual(packages.map((p) => p.name), ['alpha', 'zeta']);
  });
});

describe('parseRemove edges', () => {
  it('does not offer a line that tells how to discard the work as the reason', () => {
    const outcome = parseRemove('kept 958e4708 — its worktree is still at “/w/fix”\n  Run claude rm 958e4708 --discard-unpushed to throw the work away.\n');
    assert.equal(outcome.removed, false);
    if (!outcome.removed) assert.equal(outcome.reason, null);
  });
});
