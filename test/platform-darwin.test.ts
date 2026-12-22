// The macOS platform (src/platform/darwin.ts): today's commands, behind the interface, with their exact
// argv. Everything goes through the fakes of platform-helpers.ts and a temp HOME.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { darwinPlatform, launchAgentPlist } from '../src/platform/darwin.ts';
import { fakeMachine } from './platform-helpers.ts';
import { appPaths } from '../src/paths.ts';
import { emptySessionList, scratch, startBulbboard } from './helpers.ts';

const launcherOf = (env: NodeJS.ProcessEnv) => path.join(appPaths(env).dir, 'Bulbboard');

const SERVICE = 'gui/501/com.bulbboard.server';
const NODE = '/Users/ada/.nvm/versions/node/v24.3.0/bin/node';

function mac(options: Parameters<typeof fakeMachine>[0] = {}) {
  const machine = fakeMachine(options);
  const platform = darwinPlatform(machine.deps);
  const target = { projectRoot: '/Users/ada/code/bulbboard', node: NODE, env: machine.deps.env };
  const agent = path.join(machine.home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist');
  return { ...machine, platform, target, agent, login: platform.startAtLogin! };
}

describe('darwin platform', () => {
  it('opens the redirect file with -a and the browser osascript named', async () => {
    const machine = fakeMachine({ answer: (command) => (command === '/usr/bin/osascript' ? { stdout: '/Applications/Safari.app\n' } : undefined) });
    const problem = await darwinPlatform(machine.deps).openFile('/tmp/x/open.html');
    assert.equal(problem, null);
    assert.equal(machine.recorded.argv.length, 2);
    assert.equal(machine.recorded.argv[0]![0], '/usr/bin/osascript');
    assert.deepEqual(machine.recorded.argv[1], ['/usr/bin/open', '-a', '/Applications/Safari.app', '/tmp/x/open.html']);
  });

  it('notifies through osascript with the text in the environment only', async () => {
    const { platform, recorded } = mac();
    const sent = await platform.notify({ title: 'ada is waiting for you', message: '~/code/it' });
    assert.deepEqual(sent, { sent: true });
    assert.equal(recorded.argv.length, 1);
    assert.deepEqual(recorded.argv[0]!.slice(0, 3), ['/usr/bin/osascript', '-l', 'JavaScript']);
    assert.ok(!recorded.argv[0]!.join(' ').includes('ada is waiting'));
    assert.equal(recorded.notifyEnv[0]!.BULBBOARD_NOTICE_TITLE, 'ada is waiting for you');
    assert.equal(recorded.notifyEnv[0]!.BULBBOARD_NOTICE_MESSAGE, '~/code/it');
  });

  it('enable writes the LaunchAgent and runs nothing; disable removes it', async () => {
    const { login, target, agent, recorded } = mac();
    assert.equal(login.file, agent);
    assert.deepEqual(login.status(), { on: false, file: agent });
    assert.equal(await login.enable(target), null);
    assert.equal(readFileSync(agent, 'utf8'), launchAgentPlist(target));
    assert.deepEqual(login.status(), { on: true, file: agent });
    assert.equal(await login.disable(), null);
    assert.equal(existsSync(agent), false);
    // The job launchd already loaded still names it, and `kickstart -k` after an update starts it again.
    assert.ok(existsSync(launcherOf(target.env)), 'disable keeps the launcher');
    assert.deepEqual(recorded.calls, [], 'launchctl is left alone: the server that runs now keeps running');
  });

  it('upgrade gives an older LaunchAgent the launcher and changes nothing else in it; any other plist is left alone', async () => {
    const current = (m: ReturnType<typeof mac>) => launchAgentPlist(m.target);
    const older = (m: ReturnType<typeof mac>) => current(m).replace(`<string>${launcherOf(m.target.env)}</string>`, '<string>/bin/zsh</string>');
    const rows: Array<[string, (m: ReturnType<typeof mac>) => string | null, ((m: ReturnType<typeof mac>) => string | null), boolean]> = [
      ['an older one', older, current, true],
      ['a current one whose launcher is gone', current, current, true],
      ['another data folder’s', (m) => older(m).replaceAll('server.log', 'other.log'), (m) => older(m).replaceAll('server.log', 'other.log'), false],
      ['one written by hand', () => '<plist/>', () => '<plist/>', false],
      ['none', () => null, () => null, false],
    ];
    for (const [what, before, after, launcher] of rows) {
      const m = mac();
      mkdirSync(path.dirname(m.agent), { recursive: true });
      const text = before(m);
      if (text !== null) writeFileSync(m.agent, text);
      await m.login.upgrade!();
      assert.equal(existsSync(m.agent) ? readFileSync(m.agent, 'utf8') : null, after(m), what);
      assert.equal(existsSync(launcherOf(m.target.env)), launcher, what);
      assert.deepEqual(m.recorded.calls, [], what);
    }
  });

  it('the server upgrades an older LaunchAgent when it starts', { skip: process.platform !== 'darwin' }, async (t) => {
    const home = scratch(t, 'upgrade-login');
    const env = { HOME: home, BULBBOARD_HOME: path.join(home, 'data'), PATH: `${emptySessionList(home)}:/usr/bin:/bin` };
    const agent = path.join(home, 'Library', 'LaunchAgents', 'com.bulbboard.server.plist');
    const current = launchAgentPlist({ projectRoot: '/Users/ada/code/bulbboard', node: NODE, env });
    mkdirSync(path.dirname(agent), { recursive: true });
    writeFileSync(agent, current.replace(`<string>${launcherOf(env)}</string>`, '<string>/bin/zsh</string>'));
    const server = await startBulbboard(env);
    t.after(() => server.stop());
    assert.equal(readFileSync(agent, 'utf8'), current);
    assert.ok(existsSync(launcherOf(env)));
  });

  it('install replaces a loaded agent and bootstraps it; without start it only writes', async () => {
    const started = mac();
    await started.login.install(started.target, { start: true, replace: true });
    assert.deepEqual(started.recorded.calls, [`run launchctl bootout ${SERVICE}`, `run launchctl bootstrap gui/501 ${started.agent}`]);
    assert.equal(readFileSync(started.agent, 'utf8'), launchAgentPlist(started.target));

    const busy = mac();
    await busy.login.install(busy.target, { start: false, replace: false });
    assert.deepEqual(busy.recorded.calls, []);
    assert.ok(existsSync(busy.agent));
    assert.equal(busy.login.startCommand, `launchctl bootstrap gui/501 "${busy.agent}"`);
    assert.equal(busy.login.manager, 'launchctl');
  });

  it('install throws when bootstrap fails', async () => {
    const machine = mac({ answer: (_, args) => (args[0] === 'bootstrap' ? { code: 5, stderr: 'Bootstrap failed: 5: Input/output error\n' } : undefined) });
    await assert.rejects(machine.login.install(machine.target, { start: true, replace: false }), /launchctl bootstrap failed: Bootstrap failed: 5/);
  });

  it('uninstall boots the agent out and removes its file', async () => {
    const machine = mac();
    const { login, agent, recorded } = machine;
    mkdirSync(path.dirname(agent), { recursive: true });
    mkdirSync(path.dirname(launcherOf(machine.deps.env)), { recursive: true });
    writeFileSync(agent, 'old');
    writeFileSync(launcherOf(machine.deps.env), '');
    await login.uninstall();
    assert.deepEqual(recorded.calls, [`run launchctl bootout ${SERVICE}`]);
    assert.equal(existsSync(agent), false);
    assert.equal(existsSync(launcherOf(machine.deps.env)), false);
  });

  it('reads the pid launchd runs from launchctl print, and nothing from a failed print', async () => {
    const printed = `${SERVICE} = {\n\tstate = running\n\tpid = 4242\n}\n`;
    const running = mac({ answers: { [`launchctl print ${SERVICE}`]: { stdout: printed } } });
    assert.deepEqual(await running.login.service(1000), { loaded: true, pid: 4242 });
    const failed = mac({ answers: { [`launchctl print ${SERVICE}`]: { code: 113, stdout: printed } } });
    assert.deepEqual(await failed.login.service(1000), { loaded: false, pid: null });
    const stopped = mac({ answers: { [`launchctl print ${SERVICE}`]: { stdout: `${SERVICE} = {\n\tstate = not running\n}\n` } } });
    assert.deepEqual(await stopped.login.service(1000), { loaded: true, pid: null });
  });

  it('restarts with kickstart -k, detached or waited for', async () => {
    const { login, recorded } = mac();
    login.restartDetached();
    assert.deepEqual(recorded.calls, [`detach launchctl kickstart -k ${SERVICE}`]);
    assert.equal(await login.restart(1000), null);
    const failed = mac({ answers: { [`launchctl kickstart -k ${SERVICE}`]: { code: 3 } } });
    assert.equal(await failed.login.restart(1000), `launchctl kickstart -k ${SERVICE}`);
  });
});
