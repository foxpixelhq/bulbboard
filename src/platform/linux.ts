// Linux, WSL included: the browser through xdg-open (wslview under WSL, for the Windows browser),
// notifications through notify-send, start at login through a systemd user unit. Each answers honestly
// where its tool is missing. Never loginctl enable-linger: with linger the unit would start at boot,
// outside the desktop session, where xdg-open and notify-send have nothing to talk to.
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { NAME, UNIT } from '../brand.ts';
import { regionOfLocale } from '../language.ts';
import { appPaths } from '../paths.ts';
import { describeFailure } from '../run.ts';
import { loginCommand } from './loginCommand.ts';
import type { KeepAwakeHold, LoginTarget, Notice, Platform, PlatformDeps, Sent, StartAtLogin } from './types.ts';
import { noKeepAwake, noOpener } from './unsupported.ts';

const NOTIFY_TIMEOUT_MS = 10_000;
const SYSTEMCTL_TIMEOUT_MS = 60_000;
/** How long to wait for xdg-open to fail; one still running then has started the browser in the foreground. */
const OPEN_GRACE_MS = 5_000;

/** WSL 1 and 2: the variable WSL sets in every distribution, or the kernel's name. */
export function isWsl(deps: Pick<PlatformDeps, 'env' | 'readText'>): boolean {
  return Boolean(deps.env.WSL_DISTRO_NAME) || /microsoft/i.test(deps.readText('/proc/version') ?? '');
}

/**
 * Only the redirect file goes to the opener, never the link: argv is readable by every account. It is
 * launched, not run with a timeout: xdg-open may start the browser in the foreground and stay until it
 * closes, and a timeout would kill the browser with it.
 */
async function openFile(file: string, deps: PlatformDeps): Promise<string | null> {
  const wsl = isWsl(deps);
  const opener = wsl ? (deps.which('wslview') ?? deps.which('xdg-open')) : deps.which('xdg-open');
  if (!opener) return noOpener(wsl ? 'wslview was not found (install wslu).' : 'xdg-open was not found (install xdg-utils).');
  const name = path.basename(opener);
  if (name === 'xdg-open' && !deps.env.DISPLAY && !deps.env.WAYLAND_DISPLAY) {
    return noOpener('No graphical session here (DISPLAY and WAYLAND_DISPLAY are not set).');
  }
  const launched = await deps.launch(opener, [file], OPEN_GRACE_MS);
  if (launched.spawnError) return noOpener(`${name} could not start: ${launched.spawnError}.`);
  return launched.code === null || launched.code === 0 ? null : noOpener(`${name} exited with code ${launched.code}.`);
}

/** Whether a desktop session bus is there, which notify-send needs to reach the notification daemon. */
function sessionBus(deps: Pick<PlatformDeps, 'env' | 'exists'>): boolean {
  const runtime = deps.env.XDG_RUNTIME_DIR;
  return Boolean(deps.env.DBUS_SESSION_BUS_ADDRESS) || (Boolean(runtime) && deps.exists(path.join(runtime!, 'bus')));
}

/** What notify-send shows for a notice that has no plain version. */
export const PLAIN_NOTICE = { title: 'Bulbboard', message: 'Something needs you. The Bulbboard page says what.' };

/**
 * notify-send takes the text only as arguments, and for the moment it runs other accounts on this
 * machine can read them with ps. So it gets only the notice's plain version (no session names or
 * folders), or PLAIN_NOTICE; the page has the details. `--` ends the options, so a title that starts
 * with a dash stays text.
 */
async function notify(notice: Notice, deps: PlatformDeps): Promise<Sent> {
  const notifySend = deps.which('notify-send');
  if (!notifySend) return { sent: false, why: 'notify-send was not found: install libnotify-bin (Debian, Ubuntu) or libnotify (Fedora, Arch).' };
  if (!sessionBus(deps)) {
    return { sent: false, why: 'No desktop session bus here (DBUS_SESSION_BUS_ADDRESS is not set), so no notification daemon can be reached.' };
  }
  const { title, message } = notice.plain ?? PLAIN_NOTICE;
  const result = await deps.run(notifySend, ['--app-name=Bulbboard', '--', title, message], { timeoutMs: NOTIFY_TIMEOUT_MS });
  return result.code === 0 ? { sent: true } : { sent: false, why: describeFailure('notify-send', result, NOTIFY_TIMEOUT_MS) };
}

/** `text` as one double-quoted word of a unit file: systemd unescapes C escapes and expands % and $. */
const systemdWord = (text: string): string =>
  `"${text.replace(/[\\"]/g, (c) => `\\${c}`).replaceAll('\n', '\\n').replaceAll('%', '%%').replaceAll('$', '$$$$')}"`;

/** A path after `append:`, where systemd expands specifiers. */
const systemdPath = (file: string): string => file.replaceAll('%', '%%');

/** Login shells that take the POSIX command loginCommand writes; any other (fish) gets /bin/sh. */
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/**
 * The user unit: the person's login shell, as on macOS, so it finds claude the way a terminal does, and
 * the absolute node that ran setup. Restart=on-failure brings it back after a crash and after the exit 1
 * of a second start that found the port taken; RestartPreventExitStatus=78 leaves a moved node alone.
 */
export function systemdUnit(target: LoginTarget, dataDir: string = appPaths(target.env).dir): string {
  const log = systemdPath(path.join(dataDir, 'server.log'));
  const shell = target.env.SHELL && path.isAbsolute(target.env.SHELL) && POSIX_SHELLS.has(path.basename(target.env.SHELL)) ? target.env.SHELL : '/bin/sh';
  return [
    `# Written by ${NAME} (npm run setup, or Start at login in its settings). Run setup again after`,
    '# moving the clone or changing node.',
    '[Unit]',
    `Description=${NAME} server`,
    '',
    '[Service]',
    `ExecStart=${shell} -lc ${systemdWord(loginCommand(target))}`,
    'Restart=on-failure',
    'RestartSec=10',
    'RestartPreventExitStatus=78',
    `StandardOutput=append:${log}`,
    `StandardError=append:${log}`,
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}

/** Where systemd looks for this user's units. */
export function unitDir(deps: Pick<PlatformDeps, 'env' | 'home'>): string {
  const config = deps.env.XDG_CONFIG_HOME && path.isAbsolute(deps.env.XDG_CONFIG_HOME) ? deps.env.XDG_CONFIG_HOME : path.join(deps.home, '.config');
  return path.join(config, 'systemd', 'user');
}

/**
 * The systemd user unit. Whether it runs is asked of systemd, not read from the file: Start at login in the
 * settings removes the unit file and leaves its server running.
 */
function systemdUser(deps: PlatformDeps, systemctl: string): StartAtLogin {
  const dir = unitDir(deps);
  const file = path.join(dir, UNIT);
  /** The link `systemctl --user enable` makes: what starts the unit at login. */
  const wantsOf = (unit: string) => path.join(dir, 'default.target.wants', unit);
  const user = (args: string[], timeoutMs = SYSTEMCTL_TIMEOUT_MS) => deps.run(systemctl, ['--user', ...args], { timeoutMs });
  /** The unit systemd has loaded (systemctl show): its MainPID when it runs, null when it is loaded and does not; null when it is not loaded. */
  const loaded = async (timeoutMs: number): Promise<{ pid: number | null } | null> => {
    const shown = await user(['show', UNIT, '--property=LoadState,ActiveState,MainPID'], timeoutMs);
    if (shown.code !== 0) return null;
    const value = (key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(shown.stdout)?.[1]?.trim() ?? '';
    if (value('LoadState') !== 'loaded') return null;
    const pid = Number(value('MainPID'));
    return { pid: Number.isInteger(pid) && pid > 0 ? pid : null };
  };
  /** Why `systemctl --user <args>` did not work, or null. */
  const problem = async (args: string[]): Promise<string | null> => {
    const result = await user(args);
    return result.code === 0 ? null : `systemctl --user ${args[0]} did not work: ${describeFailure('systemctl', result, SYSTEMCTL_TIMEOUT_MS)}`;
  };
  const must = async (args: string[]): Promise<void> => {
    const failed = await problem(args);
    if (failed) throw new Error(failed);
  };
  const write = async (target: LoginTarget) => {
    await mkdir(dir, { recursive: true });
    await writeFile(file, systemdUnit(target));
  };
  return {
    file,
    manager: 'systemctl',
    startCommand: `systemctl --user start ${UNIT}`,
    status: () => ({ on: deps.exists(file) && deps.exists(wantsOf(UNIT)), file }),
    text: systemdUnit,
    // Enabled for the next login, not started: this server is the one that answers the page.
    enable: async (target) => {
      await write(target);
      return (await problem(['daemon-reload'])) ?? (await problem(['enable', UNIT]));
    },
    disable: async () => {
      const failed = await problem(['disable', UNIT]);
      await rm(file, { force: true });
      return failed ?? (await problem(['daemon-reload']));
    },
    // restart starts a stopped unit too, and moves a running one onto the new file.
    install: async (target, { start }) => {
      await write(target);
      await must(['daemon-reload']);
      await must(['enable', UNIT]);
      if (start) await must(['restart', UNIT]);
    },
    uninstall: async () => {
      await user(['disable', '--now', UNIT]);
      await rm(file, { force: true });
      await user(['daemon-reload']);
    },
    service: async (timeoutMs) => {
      const found = await loaded(timeoutMs);
      return found ? { loaded: true, pid: found.pid } : { loaded: false, pid: null };
    },
    // --no-block: systemd stops this process (and the systemctl it started) to restart it; the job is queued first.
    restartDetached: () => deps.detach(systemctl, ['--user', '--no-block', 'restart', UNIT]),
    restart: async (timeoutMs) => {
      return (await user(['restart', UNIT], timeoutMs)).code === 0 ? null : `systemctl --user restart ${UNIT}`;
    },
  };
}

/** The systemd user unit, or why there is none. */
function startAtLogin(deps: PlatformDeps): { login: StartAtLogin | null; why: string | null } {
  const systemctl = deps.which('systemctl');
  if (!systemctl) return { login: null, why: 'Start at login needs systemd, and systemctl was not found.' };
  // sd_booted(): systemd runs as the init system. WSL without [boot] systemd=true has systemctl, no systemd.
  if (!deps.exists('/run/systemd/system')) {
    return { login: null, why: 'Start at login needs systemd, which does not run here (under WSL, turn it on with [boot] systemd=true in /etc/wsl.conf).' };
  }
  return { login: systemdUser(deps, systemctl), why: null };
}

/** Absolute places only, never PATH: nothing earlier on PATH can stand in for the inhibitor. */
const INHIBIT_DIRS = ['/usr/bin', '/bin'];
const WHY = 'Bulbboard keeps this computer awake while sessions work';
/**
 * What the inhibitor holds: it runs until the server (its $1) is gone, so a server that crashes or is
 * killed leaves it for one second at most. The lock is a file descriptor every child inherits, so
 * stopping systemd-inhibit frees it when that sleep ends too.
 */
const UNTIL_SERVER_ENDS = 'while kill -0 "$1" 2>/dev/null; do sleep 1; done';

const inDirs = (deps: Pick<PlatformDeps, 'exists'>, program: string): string | null => {
  const dir = INHIBIT_DIRS.find((d) => deps.exists(path.join(d, program)));
  return dir ? path.join(dir, program) : null;
};

/**
 * Keep awake through `systemd-inhibit --what=sleep:idle --mode=block` (man systemd-inhibit): a block
 * lock on sleep and idle that logind keeps while the command it runs lives. Not under WSL, where sleep
 * belongs to Windows and a lock inside the Linux VM would hold nothing: the page would say "on" for
 * nothing. Not without systemd running (a container, a distribution with another init) either.
 */
function keepAwakeHold(deps: PlatformDeps): KeepAwakeHold {
  const tool = 'systemd-inhibit';
  if (isWsl(deps)) {
    return noKeepAwake(tool, 'Under WSL, sleep is governed by Windows, so a Linux sleep inhibitor would hold nothing. Use Windows power settings (see the WSL notes in the README).');
  }
  if (!deps.exists('/run/systemd/system')) {
    return noKeepAwake(tool, 'Keep awake needs systemd (systemd-inhibit), which does not run here (a container, or another init system).');
  }
  const inhibit = inDirs(deps, 'systemd-inhibit');
  if (!inhibit) return noKeepAwake(tool, 'systemd-inhibit was not found in /usr/bin or /bin, so Keep awake cannot hold sleep off.');
  const sh = inDirs(deps, 'sh');
  if (!sh) return noKeepAwake(tool, 'sh was not found in /usr/bin or /bin, which Keep awake needs to run the inhibitor.');
  return {
    tool,
    unavailable: null,
    command: (serverPid) => ({
      file: inhibit,
      args: ['--what=sleep:idle', '--who=Bulbboard', `--why=${WHY}`, '--mode=block', sh, '-c', UNTIL_SERVER_ENDS, 'sh', String(serverPid)],
    }),
  };
}

export function linuxPlatform(deps: PlatformDeps): Platform {
  const { login, why } = startAtLogin(deps);
  return {
    os: 'linux',
    openFile: (file) => openFile(file, deps),
    notify: (notice) => notify(notice, deps),
    notifyHelp: 'If nothing showed, check that Do Not Disturb is off.',
    appNotifications: null,
    startAtLogin: login,
    noStartAtLogin: why,
    keepAwake: keepAwakeHold(deps),
    region: async () => regionOfLocale(deps.env.LC_ALL || deps.env.LC_MESSAGES || deps.env.LANG),
  };
}
