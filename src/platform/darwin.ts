// macOS: the browser through LaunchServices and /usr/bin/open, notifications through osascript, start
// at login through a LaunchAgent that launchctl loads.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CLI, ENV_PREFIX, LAUNCH_AGENT_LABEL, NAME } from '../brand.ts';
import { STATUS_LINE, noticeLine, notificationsOf, type AppWhy } from '../appChannel.ts';
import { regionOfLocale } from '../language.ts';
import { appPaths } from '../paths.ts';
import { type Runner, describeFailure } from '../run.ts';
import { setupPaths } from '../setup.ts';
import { writeAtomically } from '../store.ts';
import { LOGIN_SHELL } from '../serverPath.ts';
import { loginCommand } from './loginCommand.ts';
import type { KeepAwakeHold, LoginTarget, Notice, Platform, PlatformDeps, Sent, StartAtLogin } from './types.ts';

const OPEN_TIMEOUT_MS = 30_000;
const QUERY_TIMEOUT_MS = 10_000;

/**
 * Asks LaunchServices which app opens http links. It is a lookup in this process, not an Apple Event to
 * another app, so macOS shows no Automation prompt. It holds no token, so it may sit in argv.
 */
const BROWSER_QUERY =
  "ObjC.import('AppKit'); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('http://127.0.0.1/')).path.js";

/**
 * Opens the Bulbboard app's bundle (src/openApp.ts), or brings it to the front when it runs: `bundle` is a
 * path, never a link, so no token is in any process's arguments. Null when it opened, else why not.
 */
export async function openAppBundle(bundle: string, run: Runner): Promise<string | null> {
  const opened = await run('/usr/bin/open', [bundle], { timeoutMs: OPEN_TIMEOUT_MS });
  return opened.code === 0 ? null : describeFailure(`open ${path.basename(bundle)}`, opened, OPEN_TIMEOUT_MS);
}

/**
 * /usr/bin/open (by full path, not whatever PATH finds) is given only the redirect file, with -a the app
 * that opens http links: the app for .html files is often an editor, which would show the link instead
 * of the page.
 */
async function openFile(file: string, deps: Pick<PlatformDeps, 'run'>): Promise<string | null> {
  const query = await deps.run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', BROWSER_QUERY], { timeoutMs: QUERY_TIMEOUT_MS });
  if (query.code !== 0) return describeFailure('Asking which app opens http links', query, QUERY_TIMEOUT_MS);
  const browser = query.stdout.trim();
  if (!browser.endsWith('.app')) return 'No app is set to open http links.';
  const result = await deps.run('/usr/bin/open', ['-a', browser, file], { timeoutMs: OPEN_TIMEOUT_MS });
  return result.code === 0 ? null : describeFailure('open', result, OPEN_TIMEOUT_MS);
}

/**
 * Reads the notice from the environment of the osascript process, never from its arguments: ps shows
 * every account the arguments of every process, and session names and messages are yours. macOS shows a
 * process's environment only to its own account (and root). NSProcessInfo reads it as UTF-8, which
 * AppleScript's `system attribute` does not. The script itself is fixed text.
 */
export const NOTIFY_ENV = { title: `${ENV_PREFIX}NOTICE_TITLE`, message: `${ENV_PREFIX}NOTICE_MESSAGE` } as const;
export const READ_NOTICE = `const env = $.NSProcessInfo.processInfo.environment; const notice = (key) => ObjC.unwrap(env.objectForKey(key)) || '';`;
const SHOW_NOTICE = `${READ_NOTICE} const app = Application.currentApplication(); app.includeStandardAdditions = true; app.displayNotification(notice('${NOTIFY_ENV.message}'), { withTitle: '${NAME}', subtitle: notice('${NOTIFY_ENV.title}') });`;

/** A macOS notification through osascript. The text goes in through the environment, never into the script or its arguments. */
function notifyViaScript(notice: Notice, deps: Pick<PlatformDeps, 'notifyExec' | 'env'>): { sent: true } {
  deps.notifyExec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SHOW_NOTICE], {
    env: { ...deps.env, [NOTIFY_ENV.title]: notice.title, [NOTIFY_ENV.message]: notice.message },
  });
  return { sent: true };
}

/**
 * What to check when no notification showed, by the way it went out. osascript's belong to Script Editor,
 * so they carry Script Editor's icon and a click on one opens its empty Open panel; the Mac app's belong
 * to Bulbboard, with its icon.
 */
export const HELP_SCRIPT =
  "If nothing showed, allow notifications for Script Editor in System Settings. These notifications come from Script Editor, so they show its icon and not Bulbboard's, and a click on one opens Script Editor and not Bulbboard: the Bulbboard Mac app fixes that (run bulbboard app, then open it).";
export const HELP_APP = 'If nothing showed, allow notifications for Bulbboard in System Settings › Notifications.';

/** The cause, as Settings and Health's tile (src/healthTile.ts) both say it. */
export const APP_DENIED = 'The Bulbboard app is running, but macOS does not allow it to send notifications.';
const FELL_BACK = "This one came from Script Editor, with its icon and not Bulbboard's, and a click on it opens Script Editor.";
const ALLOW = 'Allow Bulbboard in System Settings › Notifications';

/** What to say when the Bulbboard app ran but did not post the notice, by its reason: the way out is the one thing to do. */
export const HELP_DECLINED: Record<AppWhy, string> = {
  denied: `${APP_DENIED} ${FELL_BACK} ${ALLOW}, and the next ones come from Bulbboard.`,
  undecided: `The Bulbboard app is running, but macOS has not been told yet that it may send notifications (its question may be hidden or unanswered). ${FELL_BACK} Open the Bulbboard app and answer the question, or ${ALLOW.toLowerCase()} once it is listed there.`,
  invalid: `The Bulbboard app is running but did not accept this notification. ${FELL_BACK} Rebuild the app (bulbboard app) so that it and this server speak the same version.`,
  failed: `The Bulbboard app is running, but macOS refused to show its notification. ${FELL_BACK} ${ALLOW}.`,
  late: `The Bulbboard app is running but did not answer in time. ${FELL_BACK}`,
  refused: `The Bulbboard app is running but said no, and an older app does not say why. ${FELL_BACK} Rebuild the app (bulbboard app) and open it; then ${ALLOW.toLowerCase()} if it is not allowed yet.`,
};

/**
 * A macOS notification: through the Bulbboard Mac app when it runs and posts it (a click on it opens the
 * view the notice names, and it shows Bulbboard's icon), else through osascript as before. When the app
 * ran and said no, `declined` names why (and the Settings test says so); the server's log says it once.
 */
async function notify(notice: Notice, deps: Pick<PlatformDeps, 'notifyExec' | 'env' | 'appNotice'>): Promise<Sent> {
  const answer = deps.appNotice ? await deps.appNotice(noticeLine(notice)) : false;
  if (answer === true) return { sent: true, help: HELP_APP };
  const sent = notifyViaScript(notice, deps);
  return typeof answer === 'string' ? { ...sent, help: HELP_DECLINED[answer], declined: answer } : sent;
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const logFile = (env: NodeJS.ProcessEnv) => path.join(appPaths(env).dir, 'server.log');

/**
 * The program the LaunchAgent names first: macOS shows its file name in Login Items, as it has no signature
 * (docs/mac-app.md, Start at login). In the data folder, so no upgrade or uninstall of the package takes it
 * away, and the command after it can still say why it starts nothing.
 */
const launcherFile = (env: NodeJS.ProcessEnv) => path.join(appPaths(env).dir, NAME);
const LAUNCHER = `#!/bin/sh
# ${NAME}'s login item: macOS names it after this file. Written by ${CLI} setup.
exec ${LOGIN_SHELL} "$@"
`;

function launcherIntact(env: NodeJS.ProcessEnv): boolean {
  try {
    const file = launcherFile(env);
    return readFileSync(file, 'utf8') === LAUNCHER && (statSync(file).mode & 0o100) !== 0;
  } catch {
    return false;
  }
}

const writeLauncher = (env: NodeJS.ProcessEnv) => writeAtomically(launcherFile(env), LAUNCHER, 0o700);

/** ProgramArguments from the start, up to the login shell's -lc. */
const programStart = (program: string) => `<array>\n    <string>${escape(program)}</string>\n    <string>-lc</string>`;

/** The LaunchAgent's plist; its log goes to the data folder of target.env. */
export function launchAgentPlist(target: LoginTarget): string {
  const log = logFile(target.env);
  // launchd's own PATH is /usr/bin:/bin:/usr/sbin:/sbin; the recorded one is also what .zprofile sees.
  const environment = target.path
    ? `  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${escape(target.path)}</string>
  </dict>
`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCH_AGENT_LABEL}</string>
  <key>ProgramArguments</key>
  ${programStart(launcherFile(target.env))}
    <string>${escape(loginCommand(target))}</string>
  </array>
${environment}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>StandardOutPath</key>
  <string>${escape(log)}</string>
  <key>StandardErrorPath</key>
  <string>${escape(log)}</string>
</dict>
</plist>
`;
}

/**
 * The LaunchAgent in ~/Library/LaunchAgents, which launchd loads at every login. Whether it runs is asked of
 * launchd, not read from the file: Start at login in the settings removes the plist and leaves its server running.
 */
function launchAgent(deps: Pick<PlatformDeps, 'run' | 'detach' | 'env' | 'home' | 'uid'>): StartAtLogin {
  const file = setupPaths(deps.home).launchAgent;
  const domain = `gui/${deps.uid}`;
  const service = `${domain}/${LAUNCH_AGENT_LABEL}`;
  // launchctl answers at once; setup waited for it without a limit, a minute is as good.
  const launchctl = (args: string[], timeoutMs = 60_000) => deps.run('launchctl', args, { timeoutMs });
  /** The service launchd has loaded (launchctl print): its pid when it runs, null when it is loaded and does not; null when it is not loaded. */
  const loaded = async (timeoutMs: number): Promise<{ service: string; pid: number | null } | null> => {
    const printed = await launchctl(['print', service], timeoutMs);
    if (printed.code !== 0) return null;
    const pid = Number(/^\s*pid = (\d+)\s*$/m.exec(printed.stdout)?.[1]);
    return { service, pid: Number.isInteger(pid) ? pid : null };
  };
  return {
    file,
    manager: 'launchctl',
    startCommand: `launchctl bootstrap ${domain} "${file}"`,
    status: () => ({ on: existsSync(file), file }),
    text: launchAgentPlist,
    // launchd reads the folder at login, so the file is all it takes; launchctl is left alone: bootstrap
    // would start a second server beside this one, and bootout of the login item would stop it.
    intact: () => launcherIntact(deps.env),
    // A LaunchAgent written before the launcher names zsh first: that one entry changes, the rest stays as
    // setup wrote it. Only the plist that logs into this data folder, so another server's is left alone.
    // Remove the zsh rewrite with the next major version: every install has run a newer server by then.
    upgrade: async () => {
      const text = await readFile(file, 'utf8').catch(() => null);
      if (text === null || !text.includes(`<string>${escape(logFile(deps.env))}</string>`)) return;
      const older = programStart(LOGIN_SHELL);
      const current = programStart(launcherFile(deps.env));
      if (!launcherIntact(deps.env)) await writeLauncher(deps.env);
      if (text.includes(older)) await writeAtomically(file, text.replace(older, () => current), 0o644);
    },
    enable: async (target) => {
      await mkdir(path.dirname(file), { recursive: true });
      await writeLauncher(target.env);
      await writeFile(file, launchAgentPlist(target));
      return null;
    },
    disable: async () => {
      await rm(file, { force: true });
      return null;
    },
    install: async (target, { start, replace }) => {
      await mkdir(path.dirname(file), { recursive: true });
      if (replace) await launchctl(['bootout', service]);
      await writeLauncher(target.env);
      await writeFile(file, launchAgentPlist(target));
      if (start) {
        const loaded = await launchctl(['bootstrap', domain, file]);
        if (loaded.code !== 0) throw new Error(`launchctl bootstrap failed: ${loaded.stderr.trim() || loaded.stdout.trim()}`);
      }
    },
    uninstall: async () => {
      await launchctl(['bootout', service]);
      await rm(file, { force: true });
      await rm(launcherFile(deps.env), { force: true });
    },
    service: async (timeoutMs) => {
      const found = await loaded(timeoutMs);
      return found ? { loaded: true, pid: found.pid } : { loaded: false, pid: null };
    },
    restartDetached: () => deps.detach('launchctl', ['kickstart', '-k', service]),
    restart: async (timeoutMs) => {
      const restarted = await launchctl(['kickstart', '-k', service], timeoutMs);
      return restarted.code === 0 ? null : `launchctl kickstart -k ${service}`;
    },
  };
}

/** By full path, so nothing earlier on PATH can stand in for it. */
export const CAFFEINATE = '/usr/bin/caffeinate';

/**
 * -i holds off idle sleep, -s system sleep (on AC power only), and -w ends caffeinate together with
 * the server, also one that is killed. No -d: the display may still sleep.
 */
export const caffeinateArgs = (serverPid: number): string[] => ['-i', '-s', '-w', String(serverPid)];

const caffeinate: KeepAwakeHold = {
  tool: 'caffeinate',
  unavailable: null,
  command: (serverPid) => ({ file: CAFFEINATE, args: caffeinateArgs(serverPid) }),
};

export function darwinPlatform(deps: PlatformDeps): Platform {
  return {
    os: 'darwin',
    openFile: (file) => openFile(file, deps),
    notify: (notice) => notify(notice, deps),
    notifyHelp: HELP_SCRIPT,
    // Beside appNotice, which it asks: where macOS stands on the app's notifications, and the words for a denial.
    appNotifications: deps.appNotice
      ? { ask: async () => notificationsOf(await deps.appNotice!(STATUS_LINE)), denied: { cause: APP_DENIED, fix: HELP_DECLINED.denied } }
      : null,
    startAtLogin: launchAgent(deps),
    noStartAtLogin: null,
    keepAwake: caffeinate,
    // The region of System Settings, General, Language & Region, an override of it (@rg=) included.
    region: async () => {
      const read = await deps.run('defaults', ['read', '-g', 'AppleLocale'], { timeoutMs: 5000 });
      return read.code === 0 ? regionOfLocale(read.stdout.trim()) : null;
    },
  };
}
