// Linux (src/platform/linux.ts): xdg-open or wslview, notify-send, and a systemd user unit, each with its
// exact argv and file text, and an honest answer where the tool is missing. Every command goes to the
// fakes of platform-helpers.ts; HOME is a temp folder. Nothing runs systemctl, xdg-open or notify-send.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { ActionContext } from '../src/actions/context.ts';
import { settingActions } from '../src/actions/settings.ts';
import { planInstall, planRemove, setStartAtLogin } from '../src/install.ts';
import { platformFor, whichIn } from '../src/platform/index.ts';
import { linuxPlatform, systemdUnit } from '../src/platform/linux.ts';
import { loginShellFor } from '../src/serverPath.ts';
import { type FakeOptions, fakeMachine } from './platform-helpers.ts';

const FILE = '/home/ada/.config/bulbboard/open.html';
const SYSTEMCTL = '/usr/bin/systemctl';
const SYSTEMD = { programs: { systemctl: SYSTEMCTL }, paths: ['/run/systemd/system'] };
const DESKTOP = { PATH: '/usr/bin:/bin', DISPLAY: ':0', DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' };

function linux(options: FakeOptions = {}) {
  const machine = fakeMachine({ ...options, env: { ...DESKTOP, ...options.env } });
  machine.deps.env.BULBBOARD_HOME ??= path.join(machine.home, '.config', 'bulbboard');
  const platform = linuxPlatform(machine.deps);
  const unitDir = path.join(machine.home, '.config', 'systemd', 'user');
  const unit = path.join(unitDir, 'bulbboard.service');
  const wants = path.join(unitDir, 'default.target.wants', 'bulbboard.service');
  const target = { projectRoot: '/home/ada/code/bulbboard', node: '/home/ada/.nvm/versions/node/v24.3.0/bin/node', env: machine.deps.env };
  return { ...machine, platform, unit, wants, target };
}

describe('linux: opening the page', () => {
  it('hands only the redirect file to xdg-open', async () => {
    const { platform, recorded } = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' } });
    assert.equal(await platform.openFile(FILE), null);
    assert.deepEqual(recorded.argv, [['/usr/bin/xdg-open', FILE]]);
    assert.deepEqual(recorded.calls, [`launch /usr/bin/xdg-open ${FILE}`], 'launched, not run: a browser it starts must not be stopped');
  });

  it('is what platformFor gives Linux', async () => {
    const { deps, recorded } = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' } });
    assert.equal(await platformFor('linux', deps).openFile(FILE), null);
    assert.deepEqual(recorded.argv, [['/usr/bin/xdg-open', FILE]]);
  });

  it('under WSL opens the Windows browser with wslview, found by WSL_DISTRO_NAME or /proc/version', async () => {
    const programs = { wslview: '/usr/bin/wslview', 'xdg-open': '/usr/bin/xdg-open' };
    const byEnv = linux({ programs, env: { WSL_DISTRO_NAME: 'Ubuntu', DISPLAY: '' } });
    assert.equal(await byEnv.platform.openFile(FILE), null);
    assert.deepEqual(byEnv.recorded.argv, [['/usr/bin/wslview', FILE]]);

    const byKernel = linux({ programs, texts: { '/proc/version': 'Linux version 5.15.167.4-microsoft-standard-WSL2 (root@x) #1 SMP' } });
    assert.equal(await byKernel.platform.openFile(FILE), null);
    assert.deepEqual(byKernel.recorded.argv, [['/usr/bin/wslview', FILE]]);
  });

  it('says to open the printed link when there is no opener, no display, or the opener failed', async () => {
    const none = linux();
    assert.match((await none.platform.openFile(FILE)) ?? '', /xdg-open was not found \(install xdg-utils\)\. Open the link Bulbboard printed/);
    const wsl = linux({ env: { WSL_DISTRO_NAME: 'Ubuntu' } });
    assert.match((await wsl.platform.openFile(FILE)) ?? '', /wslview was not found \(install wslu\)/);
    const headless = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' }, env: { DISPLAY: '', WAYLAND_DISPLAY: '' } });
    assert.match((await headless.platform.openFile(FILE)) ?? '', /No graphical session here \(DISPLAY and WAYLAND_DISPLAY are not set\)\. Open the link/);
    const failed = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' }, launched: { code: 3, spawnError: null } });
    assert.match((await failed.platform.openFile(FILE)) ?? '', /^xdg-open exited with code 3\. Open the link Bulbboard printed/);
    const broken = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' }, launched: { code: null, spawnError: 'spawn EACCES' } });
    assert.match((await broken.platform.openFile(FILE)) ?? '', /^xdg-open could not start: spawn EACCES\./);
    for (const machine of [none, wsl, headless]) assert.deepEqual(machine.recorded.calls, []);
    const running = linux({ programs: { 'xdg-open': '/usr/bin/xdg-open' }, launched: { code: null, spawnError: null } });
    assert.equal(await running.platform.openFile(FILE), null, 'an opener still running (the browser it started) is a success');
  });
});

describe('finding a program on PATH', () => {
  it('takes the first absolute PATH entry that has it, never a relative one', () => {
    const runnable = (file: string) => file === 'bin/xdg-open' || file === '/usr/bin/xdg-open';
    assert.equal(whichIn({ PATH: 'bin:/opt/none:/usr/bin' }, 'xdg-open', runnable), '/usr/bin/xdg-open');
    assert.equal(whichIn({ PATH: 'bin:/opt/none' }, 'xdg-open', runnable), null);
    assert.equal(whichIn({}, 'xdg-open', runnable), null);
  });
});

describe('linux: notifications', () => {
  const notice = { title: 'ada is waiting for you', message: '-n ~/code/it' };

  it('sends through notify-send, its options ended before the text, which carries no names or folders', async () => {
    // notify-send takes the text only as arguments, which every account on the machine reads with ps.
    const { platform, recorded } = linux({ programs: { 'notify-send': '/usr/bin/notify-send' } });
    const plain = { title: 'A session is waiting for you', message: 'Bulbboard' };
    assert.deepEqual(await platform.notify({ ...notice, plain }), { sent: true });
    assert.deepEqual(recorded.argv, [['/usr/bin/notify-send', '--app-name=Bulbboard', '--', plain.title, plain.message]]);
    assert.match(platform.notifyHelp, /Do Not Disturb/);
  });

  it('sends a fixed text for a notice that has no plain version, never its own', async () => {
    const { platform, recorded } = linux({ programs: { 'notify-send': '/usr/bin/notify-send' } });
    assert.deepEqual(await platform.notify(notice), { sent: true });
    const argv = recorded.argv[0]!;
    assert.deepEqual(argv.slice(0, 3), ['/usr/bin/notify-send', '--app-name=Bulbboard', '--']);
    assert.ok(!argv.some((a) => a.includes('ada') || a.includes('code/it')), JSON.stringify(argv));
    assert.deepEqual(argv.slice(3), ['Bulbboard', 'Something needs you. The Bulbboard page says what.']);
  });

  it('the test notification says Sent with what to check on Linux', async () => {
    const { platform } = linux({ programs: { 'notify-send': '/usr/bin/notify-send' } });
    const answer = await settingActions({ platform } as unknown as ActionContext)['notify.test']!.run({}, { kind: 'page' } as never);
    assert.deepEqual(answer.body, { ok: true, message: 'Sent. If nothing showed, check that Do Not Disturb is off.' });
  });

  it('says why nothing was sent: no notify-send, no session bus, or notify-send failed', async () => {
    const missing = await linux().platform.notify(notice);
    assert.deepEqual(missing, { sent: false, why: 'notify-send was not found: install libnotify-bin (Debian, Ubuntu) or libnotify (Fedora, Arch).' });

    const noBus = linux({ programs: { 'notify-send': '/usr/bin/notify-send' }, env: { DBUS_SESSION_BUS_ADDRESS: '' } });
    const answer = await noBus.platform.notify(notice);
    assert.match(answer.sent ? '' : answer.why, /^No desktop session bus here \(DBUS_SESSION_BUS_ADDRESS is not set\)/);
    assert.deepEqual(noBus.recorded.calls, []);

    const failed = linux({
      programs: { 'notify-send': '/usr/bin/notify-send' },
      answer: () => ({ code: 1, stderr: 'GDBus.Error:org.freedesktop.DBus.Error.ServiceUnknown\n' }),
    });
    const fail = await failed.platform.notify(notice);
    assert.match(fail.sent ? '' : fail.why, /^notify-send exited with code 1: GDBus\.Error/);
  });

  it('finds the session bus in XDG_RUNTIME_DIR when the address is not set', async () => {
    const machine = linux({ programs: { 'notify-send': '/usr/bin/notify-send' }, env: { DBUS_SESSION_BUS_ADDRESS: '' } });
    const runtime = path.join(machine.home, 'run');
    mkdirSync(runtime);
    writeFileSync(path.join(runtime, 'bus'), '');
    machine.deps.env.XDG_RUNTIME_DIR = runtime;
    assert.deepEqual(await linuxPlatform(machine.deps).notify(notice), { sent: true });
  });
});

describe('linux: start at login', () => {
  it('is not there without systemd, and says why', () => {
    const noSystemctl = linux({ paths: ['/run/systemd/system'] }).platform;
    assert.equal(noSystemctl.startAtLogin, null);
    assert.equal(noSystemctl.noStartAtLogin, 'Start at login needs systemd, which is not installed here. No systemctl was found.');
    const notBooted = linux({ programs: { systemctl: SYSTEMCTL } }).platform;
    assert.equal(notBooted.startAtLogin, null);
    assert.equal(notBooted.noStartAtLogin, "Start at login needs systemd, which does not run here. Under WSL, turn it on with [boot] systemd=true in /etc/wsl.conf.");
  });

  it('writes this unit: the login shell, the absolute node, restart on failure, the log', () => {
    const { platform, target, deps } = linux(SYSTEMD);
    const log = path.join(deps.env.BULBBOARD_HOME!, 'server.log');
    const node = '/home/ada/.nvm/versions/node/v24.3.0/bin/node';
    const script = '/home/ada/code/bulbboard/bin/bulbboard.mjs';
    // The check comes first and a missing file ends with exit 0: nothing restarts what is not there (it was a cd, then exit 78).
    const command =
      `[ -x '${node}' ] && [ -f '${script}' ] || { printf '%%s\\\\n' ` + // systemd reads \\ as \, so the shell sees printf '%s\n'
      `'Bulbboard did not start: ${node} or ${script} was not found (uninstalled or moved, or node changed). ` +
      `Nothing restarts it. Run setup again: bulbboard setup (in a clone: npm run setup)' >&2; exit 0; }; exec '${node}' '${script}' serve`;
    assert.equal(
      platform.startAtLogin!.text({ ...target, env: { ...target.env, SHELL: '/bin/bash' } }),
      [
        '# Written by Bulbboard (npm run setup, or Start at login in its settings). Run setup again after',
        '# moving the clone or changing node.',
        '[Unit]',
        'Description=Bulbboard server',
        '',
        '[Service]',
        `ExecStart=/bin/bash -lc "${command}"`,
        'Restart=on-failure',
        'RestartSec=10',
        'RestartPreventExitStatus=78',
        `StandardOutput=append:${log}`,
        `StandardError=append:${log}`,
        '',
        '[Install]',
        'WantedBy=default.target',
        '',
      ].join('\n'),
    );
  });

  it('runs a POSIX login shell only, the one setup checks for claude in, and escapes what systemd would expand', () => {
    const { platform, target } = linux(SYSTEMD);
    for (const [shell, runs] of [
      ['/usr/bin/fish', '/bin/sh'], // fish does not take this command
      ['/bin/bash', '/bin/bash'],
      ['zsh', '/bin/sh'], // not absolute
      [undefined, '/bin/sh'],
    ] as const) {
      const env = { ...target.env, SHELL: shell };
      const unit = platform.startAtLogin!.text({ ...target, env });
      assert.equal(/^ExecStart=(\S+) -lc "/m.exec(unit)?.[1], runs, `SHELL=${shell}`);
      assert.equal(loginShellFor('linux', env), runs, `setup's check for claude runs the unit's shell (SHELL=${shell})`);
    }
    const odd = systemdUnit({ ...target, projectRoot: '/home/ada/100% "$HOME" \\x', env: { BULBBOARD_HOME: '/home/ada/50%/sb' } });
    assert.ok(odd.includes(`-f '/home/ada/100%% \\"$$HOME\\" \\\\x/bin/bulbboard.mjs'`), odd);
    assert.ok(odd.includes('StandardOutput=append:/home/ada/50%%/sb/server.log'), odd);
  });

  it('enable writes the unit and enables it for the next login, starting nothing; disable undoes it', async () => {
    const { platform, target, unit, wants, recorded } = linux(SYSTEMD);
    const login = platform.startAtLogin!;
    assert.equal(login.file, unit);
    assert.deepEqual(login.status(), { on: false, file: unit });
    assert.equal(await login.enable(target), null);
    assert.equal(readFileSync(unit, 'utf8'), login.text(target));
    assert.deepEqual(recorded.argv, [
      [SYSTEMCTL, '--user', 'daemon-reload'],
      [SYSTEMCTL, '--user', 'enable', 'bulbboard.service'],
    ]);
    assert.deepEqual(login.status(), { on: false, file: unit }, 'written but not enabled: nothing starts it at login');
    // systemctl enable makes this link; the fake did not, so the test does.
    mkdirSync(path.dirname(wants), { recursive: true });
    symlinkSync(unit, wants);
    assert.deepEqual(login.status(), { on: true, file: unit });

    recorded.argv.length = 0;
    assert.equal(await login.disable(), null);
    assert.equal(existsSync(unit), false);
    assert.deepEqual(recorded.argv, [
      [SYSTEMCTL, '--user', 'disable', 'bulbboard.service'],
      [SYSTEMCTL, '--user', 'daemon-reload'],
    ]);
    assert.ok(!recorded.calls.some((c) => /loginctl|linger|--now|start|restart/.test(c)), recorded.calls.join('\n'));
  });

  it('enable says what failed', async () => {
    const { platform, target } = linux({ ...SYSTEMD, answer: (_, args) => (args[1] === 'enable' ? { code: 1, stderr: 'Failed to connect to bus: No medium found\n' } : undefined) });
    assert.equal(await platform.startAtLogin!.enable(target), 'systemctl --user enable did not work: systemctl exited with code 1: Failed to connect to bus: No medium found');
  });

  it('setup installs and starts it, or only enables it while the port is in use; remove stops and deletes it', async () => {
    const started = linux(SYSTEMD);
    await started.platform.startAtLogin!.install(started.target, { start: true, replace: false });
    assert.deepEqual(started.recorded.argv, [
      [SYSTEMCTL, '--user', 'daemon-reload'],
      [SYSTEMCTL, '--user', 'enable', 'bulbboard.service'],
      [SYSTEMCTL, '--user', 'restart', 'bulbboard.service'],
    ]);
    assert.equal(started.platform.startAtLogin!.startCommand, 'systemctl --user start bulbboard.service');

    const busy = linux(SYSTEMD);
    await busy.platform.startAtLogin!.install(busy.target, { start: false, replace: true });
    assert.deepEqual(busy.recorded.argv, [
      [SYSTEMCTL, '--user', 'daemon-reload'],
      [SYSTEMCTL, '--user', 'enable', 'bulbboard.service'],
    ]);

    const failing = linux({ ...SYSTEMD, answer: (_, args) => (args[1] === 'restart' ? { code: 1, stderr: 'Job failed\n' } : undefined) });
    await assert.rejects(failing.platform.startAtLogin!.install(failing.target, { start: true, replace: false }), /systemctl --user restart did not work: .*Job failed/);

    await started.platform.startAtLogin!.uninstall();
    assert.equal(existsSync(started.unit), false);
    assert.deepEqual(started.recorded.argv.slice(3), [
      [SYSTEMCTL, '--user', 'disable', '--now', 'bulbboard.service'],
      [SYSTEMCTL, '--user', 'daemon-reload'],
    ]);
  });

  it('reads the pid systemd runs, and restarts through systemctl, detached or waited for', async () => {
    const show = `${SYSTEMCTL} --user show bulbboard.service --property=LoadState,ActiveState,MainPID`;
    const running = linux({ ...SYSTEMD, answers: { [show]: { stdout: 'LoadState=loaded\nActiveState=active\nMainPID=4242\n' } } });
    assert.deepEqual(await running.platform.startAtLogin!.service(1000), { loaded: true, pid: 4242 });
    const stopped = linux({ ...SYSTEMD, answers: { [show]: { stdout: 'LoadState=loaded\nActiveState=inactive\nMainPID=0\n' } } });
    assert.deepEqual(await stopped.platform.startAtLogin!.service(1000), { loaded: true, pid: null });
    const unknown = linux({ ...SYSTEMD, answers: { [show]: { stdout: 'LoadState=not-found\nActiveState=inactive\nMainPID=0\n' } } });
    assert.deepEqual(await unknown.platform.startAtLogin!.service(1000), { loaded: false, pid: null });
    const failed = linux({ ...SYSTEMD, answers: { [show]: { code: 1, stdout: 'LoadState=loaded\nMainPID=4242\n' } } });
    assert.deepEqual(await failed.platform.startAtLogin!.service(1000), { loaded: false, pid: null });

    running.platform.startAtLogin!.restartDetached();
    assert.deepEqual(running.recorded.argv.at(-1), [SYSTEMCTL, '--user', '--no-block', 'restart', 'bulbboard.service']);
    assert.ok(running.recorded.calls.at(-1)!.startsWith('detach '));
    assert.equal(await running.platform.startAtLogin!.restart(1000), null);
    const refused = linux({ ...SYSTEMD, answer: (_, args) => (args.includes('restart') ? { code: 1 } : undefined) });
    assert.equal(await refused.platform.startAtLogin!.restart(1000), 'systemctl --user restart bulbboard.service');
  });
});

describe('linux: setup and the settings switch', () => {
  const context = (machine: ReturnType<typeof linux>) => ({
    home: machine.home,
    projectRoot: machine.target.projectRoot,
    env: machine.deps.env,
    gitName: null,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    portBusy: async () => false,
    uid: 1000,
    node: machine.target.node,
    platform: machine.platform,
  });

  it('the settings switch writes the unit and no plist', async () => {
    const machine = linux(SYSTEMD);
    const answer = await setStartAtLogin(context(machine), true);
    assert.equal(answer.ok, true, answer.message);
    assert.match(answer.message, /next login/);
    assert.ok(existsSync(machine.unit));
    assert.equal(existsSync(path.join(machine.home, 'Library')), false, 'no LaunchAgent on Linux');
  });

  it('without systemd the switch refuses and writes nothing', async () => {
    const machine = linux();
    const answer = await setStartAtLogin(context(machine), true);
    assert.deepEqual(answer, { ok: false, code: 'invalid', message: 'Start at login needs systemd, which is not installed here. No systemctl was found.' });
    assert.equal(existsSync(path.join(machine.home, '.config', 'systemd')), false);
    assert.equal(existsSync(path.join(machine.home, 'Library')), false);
  });

  it('setup plans the unit with systemctl, and remove takes it back', async () => {
    const machine = linux(SYSTEMD);
    const ctx = context(machine);
    const steps = await planInstall(ctx, { login: true, statusLine: false, skill: false, cli: false, guardrails: false });
    const login = steps.find((s) => s.id === 'login')!;
    assert.equal(login.detail, `Write ${machine.unit} and start Bulbboard with systemctl. Logs go to ${path.join(machine.deps.env.BULBBOARD_HOME!, 'server.log')}.`);
    await login.apply!();
    assert.ok(existsSync(machine.unit));
    const removal = (await planRemove(ctx)).find((s) => s.id === 'login')!;
    assert.equal(removal.detail, `Stop Bulbboard's login item and remove ${machine.unit}.`);
    await removal.apply!();
    assert.equal(existsSync(machine.unit), false);
    assert.equal(existsSync(path.join(machine.home, 'Library')), false);
  });
});
