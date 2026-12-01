// Whether gh is ready for push-branch (src/ghReady.ts): what each answer of `gh auth token --hostname github.com`
// means (a table, gh stood in for), and the same words where they show in a running server: the message of turning
// Push and open pull requests without asking on, and Health's tile while it is on (a made-up gh on its PATH).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GH_INSTALL, GH_LOGIN, ghAdvice, ghTile } from '../src/ghReady.ts';
import type { RunResult, Runner } from '../src/run.ts';
import { emptySessionList, scratch, startBulbboard } from './helpers.ts';

const result = (r: Partial<RunResult>): RunResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false, ...r });

describe('whether gh is ready for push-branch', () => {
  it('asks gh for its github.com login only, and says the fix for a missing gh, a missing login and no answer', async () => {
    const rows: Array<[string, Partial<RunResult>, string | null]> = [
      ['logged in', { code: 0, stdout: 'gho_made_up\n' }, null],
      ['not installed', { code: null, spawnError: 'spawn gh ENOENT' }, `The GitHub CLI (gh) is not installed or not on Bulbboard's PATH. ${GH_INSTALL}`],
      ['no login for github.com', { code: 1, stderr: 'no oauth token found for github.com' }, `The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}`],
      ['no answer', { code: null, timedOut: true }, `gh did not answer in 20 s when asked for its github.com login. ${GH_LOGIN}`],
    ];
    for (const [name, answer, advice] of rows) {
      const calls: Array<[string, string[]]> = [];
      const run: Runner = async (command, args) => (calls.push([command, args]), result(answer));
      assert.equal(await ghAdvice(run), advice, name);
      // A local read of gh's stored login: no `gh auth status`, which asks GitHub.
      assert.deepEqual(calls, [['gh', ['auth', 'token', '--hostname', 'github.com']]], name);
      const tile = ghTile(advice);
      assert.deepEqual(tile && [tile.tone, tile.title, tile.cause, tile.fix], advice === null ? null : ['warn', 'GitHub CLI not ready for push-branch', 'Workers cannot push or open pull requests without asking.', advice], name);
    }
  });
});

describe('gh in a running server', () => {
  it('turning the setting on says the fix when gh is not ready, and Health shows it while the setting is on', async (t) => {
    const home = scratch(t, 'gh-ready');
    const appDir = path.join(home, '.config', 'bulbboard');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off' }));
    const bin = emptySessionList(home);
    // A gh that holds no login while the file `logged-in` is missing.
    const loggedIn = path.join(home, 'logged-in');
    writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n[ -f ${JSON.stringify(loggedIn)} ] && { echo gho_made_up; exit 0; }\necho 'no oauth token found for github.com' >&2\nexit 1\n`);
    chmodSync(path.join(bin, 'gh'), 0o755);
    const token = 'test-token-gh-ready';
    const server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: token, BULBBOARD_ROOTS: path.join(home, 'code'), BULBBOARD_OPERATOR: 'Ada' });
    t.after(() => server.stop());
    const origin = `http://127.0.0.1:${server.port}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const update = async (body: Record<string, unknown>) => (await fetch(`${origin}/api/actions/settings.update`, { method: 'POST', headers: { ...headers, origin }, body: JSON.stringify(body) })).json() as Promise<{ ok: boolean; message: string }>;
    const tileNow = async () => ((await (await fetch(`${origin}/api/state`, { headers })).json()) as { ghReady: { title: string; fix: string } | null }).ghReady;

    assert.equal(await tileNow(), null, 'off: no tile');
    assert.deepEqual(await update({ pushBranch: 'on' }), { ok: true, message: `Saved. The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}`, level: 'balanced' });
    assert.deepEqual(await tileNow(), { tone: 'warn', title: 'GitHub CLI not ready for push-branch', cause: 'Workers cannot push or open pull requests without asking.', fix: `The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}` });
    assert.equal((await update({ pushBranch: 'off' })).message, 'Saved.', 'turned off: nothing about gh');
    assert.equal(await tileNow(), null, 'off again: no tile');
    writeFileSync(loggedIn, '');
    assert.equal((await update({ pushBranch: 'on' })).message, 'Saved.', 'gh ready: nothing to fix');
    assert.equal(await tileNow(), null, 'gh ready: no tile');
  });
});
