// The setup guide's "Start at login" item follows the platform layer (src/platform/): a LaunchAgent on
// macOS, a systemd user unit on Linux (WSL included, with its reason when systemd is off), and an honest
// "not available" elsewhere. The platform is injected, so no test depends on the machine it runs on.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideActions } from '../src/actions/guide.ts';
import { APP_SOURCE_KEY } from '../src/macApp.ts';
import type { ActionContext } from '../src/actions/context.ts';
import { darwinPlatform } from '../src/platform/darwin.ts';
import { linuxPlatform } from '../src/platform/linux.ts';
import { unsupportedPlatform } from '../src/platform/unsupported.ts';
import { fakeMachine } from './platform-helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const SYSTEMD = { programs: { systemctl: '/usr/bin/systemctl' }, paths: ['/run/systemd/system'] };

interface LoginItem {
  id: string;
  detail: string;
  canApply: boolean;
  canUndo: boolean;
  undoDetail: string;
  unavailable: string | null;
}

async function loginItem(platform: ActionContext['platform'], home: string): Promise<LoginItem> {
  return (await planItems(platform, home)).find((i) => i.id === 'login')!;
}

/** The guide's change lists as setup.plan answers the page in a browser. */
async function planItems(platform: ActionContext['platform'], home: string): Promise<LoginItem[]> {
  const ctx = {
    home,
    projectRoot,
    platform,
    run: async () => ({ code: 1, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 0, truncated: false }),
  } as unknown as ActionContext;
  const answer = await guideActions(ctx)['setup.plan']!.run({}, { kind: 'page' } as never);
  return (answer.body as unknown as { items: LoginItem[] }).items;
}

describe('the setup guide: Start at login follows the platform layer', () => {
  it('Linux with systemd: offers the systemd user unit, not the LaunchAgent', async () => {
    const m = fakeMachine(SYSTEMD);
    const item = await loginItem(linuxPlatform(m.deps), m.home);
    assert.equal(item.canApply, true);
    assert.equal(item.unavailable, null);
    assert.match(item.detail, /bulbboard\.service/);
    assert.match(item.detail, /systemd/);
    assert.doesNotMatch(item.detail, /LaunchAgent|launchctl|\.plist/);
  });

  it('macOS: offers the LaunchAgent', async () => {
    const m = fakeMachine({});
    const item = await loginItem(darwinPlatform(m.deps), m.home);
    assert.equal(item.canApply, true);
    assert.equal(item.unavailable, null);
    assert.match(item.detail, /com\.bulbboard\.server\.plist/);
    assert.match(item.detail, /launchctl/);
  });

  it('Linux without systemd (WSL, or none installed): nothing to apply, and the platform’s first sentence says why, with no path or command', async () => {
    const rows: Array<[string, Parameters<typeof fakeMachine>[0], string]> = [
      ['systemd not running (WSL)', { programs: { systemctl: '/usr/bin/systemctl' }, env: { WSL_DISTRO_NAME: 'Ubuntu' } }, 'Start at login needs systemd, which does not run here.'],
      ['no systemd', {}, 'Start at login needs systemd, which is not installed here.'],
    ];
    for (const [what, machine, reason] of rows) {
      const m = fakeMachine(machine);
      const item = await loginItem(linuxPlatform(m.deps), m.home);
      assert.equal(item.canApply, false, what);
      // The advice (the WSL file and its line, the program not found) is Health's and the docs'; the guide draws no path.
      assert.equal(item.unavailable, reason, what);
    }
  });

  it('macOS: the Undo of start at login and of the Mac app each keep runtime.json while the other still needs it, and an app that cannot be built says why', async () => {
    // runtime.json is where the app finds node and the install, and what the LaunchAgent's server starts from.
    const rows: Array<{ app: boolean; login: boolean; loginTakesRuntime: boolean | null; appTakesRuntime: boolean | null }> = [
      { app: false, login: true, loginTakesRuntime: true, appTakesRuntime: null },
      { app: true, login: false, loginTakesRuntime: null, appTakesRuntime: true },
      { app: true, login: true, loginTakesRuntime: false, appTakesRuntime: false },
    ];
    const saved = process.env.BULBBOARD_HOME;
    const savedPath = process.env.PATH;
    try {
      for (const row of rows) {
        const m = fakeMachine({});
        process.env.BULBBOARD_HOME = path.join(m.home, '.config', 'bulbboard');
        mkdirSync(process.env.BULBBOARD_HOME, { recursive: true });
        writeFileSync(path.join(process.env.BULBBOARD_HOME, 'runtime.json'), '{}');
        if (row.login) {
          mkdirSync(path.join(m.home, 'Library', 'LaunchAgents'), { recursive: true });
          writeFileSync(path.join(m.home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist'), '<plist/>');
        }
        if (row.app) {
          mkdirSync(path.join(m.home, 'Applications', 'Bulbboard.app', 'Contents'), { recursive: true });
          writeFileSync(path.join(m.home, 'Applications', 'Bulbboard.app', 'Contents', 'Info.plist'), `<key>${APP_SOURCE_KEY}</key><string>${'a'.repeat(64)}</string>`);
        }
        const items = await planItems(darwinPlatform(m.deps), m.home);
        const takes = (id: string) => {
          const item = items.find((i) => i.id === id)!;
          return item.canUndo ? item.undoDetail.includes('runtime.json') : null;
        };
        assert.deepEqual([takes('login'), takes('app')], [row.loginTakesRuntime, row.appTakesRuntime], JSON.stringify(row));
      }
      // No Swift compiler (the Command Line Tools are missing): the app's item says why in place of a change, never "done".
      process.env.PATH = '/nonexistent-bin';
      const m = fakeMachine({});
      process.env.BULBBOARD_HOME = path.join(m.home, '.config', 'bulbboard');
      const app = (await planItems(darwinPlatform(m.deps), m.home)).find((i) => i.id === 'app')!;
      assert.equal(app.canApply, false);
      // One sentence of what is missing: no command in the guide (the advice with xcode-select is Health's and the docs').
      assert.equal(app.unavailable, 'The Xcode Command Line Tools are not installed, so the app cannot be built here.');
    } finally {
      if (saved === undefined) delete process.env.BULBBOARD_HOME;
      else process.env.BULBBOARD_HOME = saved;
      process.env.PATH = savedPath;
    }
  });

  it('another system: not available yet, and nothing to apply', async () => {
    const m = fakeMachine({});
    const item = await loginItem(unsupportedPlatform('win32'), m.home);
    assert.equal(item.canApply, false);
    assert.match(item.unavailable ?? '', /not available on .* yet/);
    assert.equal(item.detail, '');
  });
});
