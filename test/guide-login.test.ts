// The setup guide's "Start at login" item follows the platform layer (src/platform/): a LaunchAgent on
// macOS, a systemd user unit on Linux (WSL included, with its reason when systemd is off), and an honest
// "not available" elsewhere. The platform is injected, so no test depends on the machine it runs on.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { guideActions } from '../src/actions/guide.ts';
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
  unavailable: string | null;
}

async function loginItem(platform: ActionContext['platform'], home: string): Promise<LoginItem> {
  const ctx = {
    home,
    projectRoot,
    platform,
    run: async () => ({ code: 1, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 0, truncated: false }),
  } as unknown as ActionContext;
  const answer = await guideActions(ctx)['setup.plan']!.run({}, { kind: 'page' } as never);
  const items = (answer.body as unknown as { items: LoginItem[] }).items;
  return items.find((i) => i.id === 'login')!;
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

  it('Linux without systemd running (WSL): nothing to apply, and the platform says why', async () => {
    const m = fakeMachine({ programs: { systemctl: '/usr/bin/systemctl' }, env: { WSL_DISTRO_NAME: 'Ubuntu' } });
    const item = await loginItem(linuxPlatform(m.deps), m.home);
    assert.equal(item.canApply, false);
    assert.match(item.unavailable ?? '', /\[boot\] systemd=true/);
  });

  it('another system: not available yet, and nothing to apply', async () => {
    const m = fakeMachine({});
    const item = await loginItem(unsupportedPlatform('win32'), m.home);
    assert.equal(item.canApply, false);
    assert.match(item.unavailable ?? '', /not available on .* yet/);
    assert.equal(item.detail, '');
  });
});
