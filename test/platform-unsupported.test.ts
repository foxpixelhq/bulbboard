// Off macOS and Linux, Bulbboard says what it cannot do instead of pretending: no LaunchAgent written
// and called a login item, no "Sent" for a notification that never went out, and the printed link
// named when no browser can be opened. Every command goes to a fake; HOME is a temp folder.
import { HELP_SCRIPT } from '../src/platform/darwin.ts';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ActionContext } from '../src/actions/context.ts';
import { settingActions } from '../src/actions/settings.ts';
import { planInstall, setStartAtLogin } from '../src/install.ts';
import { platformFor } from '../src/platform/index.ts';
import { rollback } from '../scripts/rollback.ts';
import { result, scratch } from './helpers.ts';
import { fakeMachine } from './platform-helpers.ts';

const OTHERS: NodeJS.Platform[] = ['win32', 'freebsd'];

describe('a system without an implementation', () => {
  for (const os of OTHERS) {
    it(`${os}: runs nothing, opens nothing, sends nothing, and says so`, async () => {
      const { deps, recorded } = fakeMachine();
      const platform = platformFor(os, deps);
      assert.equal(platform.os, os);
      assert.match((await platform.openFile('/tmp/x/open.html')) ?? '', /cannot open a browser on .* yet\. Open the link Bulbboard printed/);
      const sent = await platform.notify({ title: 't', message: 'm' });
      assert.equal(sent.sent, false);
      assert.match(sent.sent ? '' : sent.why, /cannot show notifications on .* yet/);
      assert.equal(platform.startAtLogin, null);
      assert.match(platform.noStartAtLogin ?? '', /^Start at login is not available on .* yet\.$/);
      assert.deepEqual(recorded.calls, []);
    });
  }
});

function installContext(os: NodeJS.Platform) {
  const { deps, home, recorded } = fakeMachine();
  return {
    home,
    recorded,
    ctx: {
      home,
      projectRoot: '/Users/ada/code/bulbboard',
      env: deps.env,
      gitName: null,
      exec: async (command: string, args: string[]) => {
        recorded.calls.push(`exec ${[command, ...args].join(' ')}`);
        return { code: 0, stdout: '', stderr: '' };
      },
      portBusy: async () => false,
      uid: 501,
      node: '/usr/bin/node',
      os,
    },
  };
}

describe('start at login where there is none', () => {
  it('the settings switch refuses with the reason and writes no LaunchAgent', async () => {
    const { ctx, home, recorded } = installContext('win32');
    const answer = await setStartAtLogin(ctx, true);
    assert.deepEqual(answer, { ok: false, code: 'invalid', message: 'Start at login is not available on Windows yet.' });
    assert.equal(existsSync(path.join(home, 'Library')), false, 'no plist');
    assert.deepEqual(recorded.calls, []);
  });

  it('setup plans no Start at login step and runs no launchctl', async () => {
    const { ctx, recorded } = installContext('win32');
    const steps = await planInstall(ctx, { login: true, statusLine: false, skill: false, cli: false, guardrails: false });
    assert.ok(!steps.some((s) => s.id === 'login'), steps.map((s) => s.label).join(', '));
    for (const step of steps) await step.apply?.();
    assert.ok(!recorded.calls.some((c) => c.includes('launchctl')), recorded.calls.join('\n'));
  });
});

describe('the test notification', () => {
  const testNotice = (platform: ReturnType<typeof platformFor>) =>
    settingActions({ platform } as unknown as ActionContext)['notify.test']!.run({}, { kind: 'page' } as never);

  it('says nothing was sent, and why, where nothing can be', async () => {
    const answer = await testNotice(platformFor('win32', fakeMachine().deps));
    assert.equal(answer.status, 400);
    assert.deepEqual(answer.body, { ok: false, code: 'invalid', message: 'Nothing was sent: Bulbboard cannot show notifications on Windows yet.' });
  });

  it('says Sent where it went out (macOS)', async () => {
    const machine = fakeMachine();
    const answer = await testNotice(platformFor('darwin', machine.deps));
    assert.equal(answer.status, 200);
    assert.equal((answer.body as { message: string }).message, `Sent. ${HELP_SCRIPT}`);
    assert.equal(machine.recorded.argv[0]![0], '/usr/bin/osascript');
  });
});

describe('the settings switch', () => {
  it('acts on the platform it is given: none here, so it refuses and writes nothing', async () => {
    const { deps, home } = fakeMachine();
    const actions = settingActions({ platform: platformFor('win32', deps), home, projectRoot: '/Users/ada/code/bulbboard' } as unknown as ActionContext);
    const answer = await actions['login.set']!.run({ on: true }, { kind: 'page' } as never);
    assert.equal(answer.status, 400);
    assert.equal(existsSync(path.join(home, 'Library')), false);
  });
});

describe('npm run rollback where there is no login item', () => {
  it('runs no launchctl and says to start Bulbboard again', async (t) => {
    const root = scratch(t, 'rollback');
    const recordFile = path.join(root, 'last-update.json');
    const from = 'a'.repeat(40);
    const to = 'b'.repeat(40);
    writeFileSync(recordFile, JSON.stringify({ root, from: '0.1.0', to: '0.2.0', fromCommit: from, toCommit: to, mode: 'tag', undo: 'git checkout', at: 1 }));
    const calls: string[] = [];
    const answer = await rollback({
      root,
      recordFile,
      uid: 501,
      os: 'win32',
      run: async (command, args) => {
        calls.push([command, ...args].join(' '));
        if (args[0] === 'rev-parse') return result({ stdout: `${to}\n` });
        if (args[0] === 'show') return result({ stdout: '{"lockfileVersion":3}' });
        return result({});
      },
    });
    assert.equal(answer.ok, true, answer.message);
    assert.match(answer.message, /Start Bulbboard again/);
    assert.ok(!calls.some((c) => c.startsWith('launchctl')), calls.join('\n'));
    assert.equal(existsSync(recordFile), false);
  });
});
