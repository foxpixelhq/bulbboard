// The platform layer's interfaces: what Bulbboard asks of the operating system, one narrow interface
// per concern, so the rest of the code stops asking process.platform (Windows and
// Linux later). Each operating system has one implementation in this folder; src/platform/index.ts picks it.
import type { AppAnswer, AppNotifications, AppWhy } from '../appChannel.ts';
import type { Runner } from '../run.ts';

/** A notification: its title and one line under it. Session names and folders, so yours. */
export interface Notice {
  title: string;
  message: string;
  /**
   * The same notice without names or folders, for a platform that can hand the text over only where
   * other accounts read it (notify-send's arguments on Linux, shown by ps). Left out, such a platform
   * sends a fixed text instead; the details stay on the page.
   */
  plain?: { title: string; message: string };
  /**
   * A path of the local page that a click on the notification opens (src/appChannel.ts, NOTICE_PATH): the
   * session or Calls for you that caused it. Only a platform whose notifications can say so uses it (the Mac app).
   */
  path?: string;
}

/**
 * Whether a notification went out, and why not when it did not. `help`: what to check when none showed,
 * for the way it actually went out (it replaces the platform's notifyHelp). `declined`: the Mac app was
 * running and said no for that reason, so the notice went out through osascript with Script Editor's icon.
 */
export type Sent = { sent: true; help?: string; declined?: AppWhy } | { sent: false; why: string };

/** The Mac app's notifications as a Platform offers them (Platform.appNotifications). */
export interface AppNotificationsSource {
  /** Asks the app where its notifications stand, without sending one; never rejects. */
  ask(): Promise<AppNotifications>;
  /** The words for a denial, for Health's tile: the cause as one sentence, and the longer fix as its tooltip. */
  readonly denied: { cause: string; fix: string };
}

/** Starts a program and forgets it; the text it gets goes in `env`, never in `args`. */
export type NotifyExec = (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => void;

/** Starts a program that outlives this process (a restart through the service manager stops it). */
export type Detach = (command: string, args: string[]) => void;

/**
 * Starts a program that may keep running (a browser that xdg-open starts in the foreground), waits at
 * most `graceMs` for it to end, and never stops it. `code` is null while it still runs.
 */
export type Launch = (command: string, args: string[], graceMs: number) => Promise<{ code: number | null; spawnError: string | null }>;

/** Everything an implementation reaches outside this process through. Tests pass fakes for all of it. */
export interface PlatformDeps {
  /** Commands that answer: osascript, open, launchctl, systemctl. */
  run: Runner;
  notifyExec: NotifyExec;
  detach: Detach;
  launch: Launch;
  env: NodeJS.ProcessEnv;
  home: string;
  uid: number;
  /**
   * Hands one request line to the Mac app, which posts the notification as itself (src/appChannel.ts):
   * true when it did, the reason (AppWhy) when it ran and did not. Absent where there is no such app;
   * false when it is not running or did not answer.
   */
  appNotice?: (line: string) => Promise<AppAnswer>;
  /** The absolute path of a program on PATH, or null. */
  which: (program: string) => string | null;
  /** A file's text, or null when it cannot be read (/proc/version). */
  readText: (file: string) => string | null;
  /** Whether a path exists, links not followed (a unit's enable link, /run/systemd/system). */
  exists: (file: string) => boolean;
}

/** Where the login item starts the server from. */
export interface LoginTarget {
  /** The package root to save: the stable one (installInfo().stableRoot), so a brew upgrade does not leave a Cellar path. */
  projectRoot: string;
  /** The node to save (installInfo().node, stableNode of the one that ran setup), by absolute path: a login shell may not find it. */
  node: string;
  /** The PATH the server gets (src/serverPath.ts serverPath): claude's folder first. Absent: whatever the login shell sets. */
  path?: string | null;
  env: NodeJS.ProcessEnv;
}

/** Whether Bulbboard starts at login, and the file that says so. */
export interface LoginState {
  on: boolean;
  file: string;
}

/**
 * Start at login: a LaunchAgent on macOS, a systemd user unit on Linux. Two callers with two needs: the
 * settings dialog (enable, disable) changes only what happens at the next login, because the server that
 * answers it runs now; setup (install, uninstall) also starts or stops the login item now.
 */
export interface StartAtLogin {
  /** The file that makes Bulbboard start at login. */
  readonly file: string;
  /** Read from disk only, no command: the state asks on every build. */
  status(): LoginState;
  /** The file's text for this clone and node. */
  text(target: LoginTarget): string;
  /** False when a file the text relies on is gone or changed (macOS: the launcher), so it is written again. */
  intact?(): boolean;
  /** At server start: brings a file an older version wrote up to date, without the service manager. */
  upgrade?(): Promise<void>;
  /** On from the next login; the server that runs now is left alone. Why it failed, or null. */
  enable(target: LoginTarget): Promise<string | null>;
  /** Off from the next login; the server that runs now keeps running. Why it failed, or null. */
  disable(): Promise<string | null>;
  /** Setup: writes the file, replacing a loaded one, and starts it when `start`. Throws when it fails. */
  install(target: LoginTarget, options: { start: boolean; replace: boolean }): Promise<void>;
  /** Setup --remove: stops the login item and removes its file. */
  uninstall(): Promise<void>;
  /** The command that starts it by hand, for when setup could not (the port was in use). */
  readonly startCommand: string;
  /** What starts it, for messages: launchctl, systemctl. */
  readonly manager: string;
  /** Whether the service manager knows the login item, and the pid it runs now. */
  service(timeoutMs: number): Promise<{ loaded: boolean; pid: number | null }>;
  /** Restarts it without waiting: the restart stops this very process, so the command outlives it. */
  restartDetached(): void;
  /** Restarts it and waits (npm run rollback, another process). Null when it worked, else what to run by hand. */
  restart(timeoutMs: number): Promise<string | null>;
}

/** What keeps the machine awake while a program runs: caffeinate on macOS, systemd-inhibit on Linux. */
export interface KeepAwakeHold {
  /** The program's name, for messages. */
  readonly tool: string;
  /** Null when sleep can be held off here; else why not, in one sentence (no systemd, WSL, not built yet). */
  readonly unavailable: string | null;
  /**
   * The program and arguments that hold sleep off for as long as they run, and end with the server
   * (`serverPid`) even when the server is killed. Never called while `unavailable` is set.
   */
  command(serverPid: number): { file: string; args: string[] };
}

export interface Platform {
  readonly os: NodeJS.Platform;
  /**
   * Opens a local file in the browser: the redirect page that holds the link, so the token never goes
   * into any process's arguments. Null when it opened, else why not.
   */
  openFile(file: string): Promise<string | null>;
  /** Shows a notification. The text never goes into any process's arguments where that can be avoided. */
  notify(notice: Notice): Promise<Sent>;
  /** What to check when a notification went out and none showed, for the test notification. */
  readonly notifyHelp: string;
  /**
   * Where the Mac app's notifications stand, and the words for a denial (Health's tile, src/healthTile.ts). Null where
   * there is no such app: nothing is asked, and no poller runs.
   */
  readonly appNotifications: AppNotificationsSource | null;
  /** Null where Bulbboard cannot start at login on this system. */
  readonly startAtLogin: StartAtLogin | null;
  /**
   * Why startAtLogin is null, in one line; null when it is there. Its first sentence says what is missing with no path
   * or command (the setup guide shows only that); what to do may follow.
   */
  readonly noStartAtLogin: string | null;
  /** Keep awake: what to run to hold sleep off, or why that is not possible here. */
  readonly keepAwake: KeepAwakeHold;
  /**
   * The region this computer is set to, an upper-case country code such as PL, or null when it names none:
   * the legal advisor's jurisdiction when the setting is Auto (src/lawResearch.ts).
   */
  region(): Promise<string | null>;
}
