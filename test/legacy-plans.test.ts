// Merge plans left the core (they return in the Team module). An install that has a plans.json from before keeps
// it on disk, untouched: the real server (src/main.ts) starts on it, reads nothing from it, never calls `gh`, and
// has no plans in its state, its sources or its commands.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { DashboardState } from '../src/state.ts';
import { type RunningBulbboard, scratch, startBulbboard } from './helpers.ts';

const TOKEN = 'test-token-0123456789';

const LEFT_BEHIND: Array<[string, string]> = [
  ['a plan with its pull requests', JSON.stringify([{ name: 'login', prs: ['https://github.com/acme/app/pull/1', 'https://github.com/acme/app/pull/2'], by: 'the orchestrator', createdAt: 1 }], null, 2)],
  ['a file that is not JSON', '[{ "name": "login", "prs": ['],
];

describe('plans.json from an earlier version', () => {
  const servers: RunningBulbboard[] = [];
  after(async () => {
    await Promise.all(servers.map((s) => s.stop()));
  });

  for (const [what, content] of LEFT_BEHIND) {
    it(`stays on disk as it was, and nothing reads it or fails: ${what}`, { timeout: 60_000 }, async () => {
      // Not named after plans: the server's warnings name its PATH, which holds this folder.
      const home = scratch(null, 'legacy-left-behind');
      const bin = path.join(home, 'bin');
      const config = path.join(home, '.config', 'bulbboard');
      mkdirSync(bin);
      mkdirSync(config, { recursive: true });
      symlinkSync(process.execPath, path.join(bin, 'node'));
      // A gh that notes it was called: the core no longer runs it.
      const called = path.join(home, 'gh-called');
      writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" >> '${called}'\nexit 1\n`);
      chmodSync(path.join(bin, 'gh'), 0o755);
      const file = path.join(config, 'plans.json');
      writeFileSync(file, content);
      const before = statSync(file);

      const server = await startBulbboard({ PATH: `${bin}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: config, BULBBOARD_TOKEN: TOKEN });
      servers.push(server);
      const get = async (url: string): Promise<Response> => fetch(`http://127.0.0.1:${server.port}${url}`, { headers: { Authorization: `Bearer ${TOKEN}` }, signal: AbortSignal.timeout(5_000) });

      // The first state, then a second one after the pollers had a round: nothing of plans anywhere.
      assert.equal((await get('/api/state')).status, 200);
      await sleep(1_500);
      const res = await get('/api/state');
      assert.equal(res.status, 200);
      const state = (await res.json()) as DashboardState & Record<string, unknown>;
      assert.ok(!('plans' in state), 'no plans in the state');
      assert.ok(!('plans' in state.sources), 'no plans among the sources');
      assert.deepEqual(state.needsYou.filter((n) => n.kind === 'module'), [], 'no "can merge now" item');
      assert.ok(!state.warnings.some((w) => /plan/i.test(w)), `no warning about it: ${JSON.stringify(state.warnings)}`);
      assert.ok(!/plans\.json/.test(server.output()), `the server never mentions the file: ${server.output()}`);
      const post = (url: string, body: unknown) =>
        fetch(`http://127.0.0.1:${server.port}${url}`, { method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(5_000) });
      assert.equal((await post('/api/refresh', { source: 'plans' })).status, 400, 'plans is no source to refresh');
      assert.equal((await post('/api/actions/plans.set', { name: 'login', prs: ['acme/app#1'] })).status, 404, 'and no action sets one');

      assert.equal(existsSync(called), false, 'gh was never run');
      assert.equal(readFileSync(file, 'utf8'), content, 'the file is as it was');
      assert.equal(statSync(file).mtimeMs, before.mtimeMs, 'and was not rewritten');
    });
  }
});
