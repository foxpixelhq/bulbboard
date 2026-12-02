// `bulbboard` with no command, `bulbboard open` and `bulbboard setup` in a terminal: Bulbboard opens, and asks
// nothing. On a Mac with the command line tools the Mac app opens, built first when it is missing or was built
// from another mac/Bulbboard.swift (after brew upgrade); the app starts the server as its own child (no
// LaunchAgent until the setup guide's Start at login), and on a first start the page shows the setup guide.
// Without the tools (never asked by running macOS's stand-in swiftc), from npx or off macOS, the server starts
// in the background and the page opens in the browser. A few lines of output, at most five.

import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CLI } from './brand.ts';
import { type InstallContext, installContext, runtimeStep } from './install.ts';
import { installInfo } from './installKind.ts';
import { appBundle, appState, buildApp, toolsProblem } from './macApp.ts';
import { appPaths } from './paths.ts';
import { openAppBundle } from './platform/darwin.ts';
import { type Runner, run as realRun } from './run.ts';
import { type OpenWait, type PageOpener, openWhenAnswering, pageOpener } from './setupOpen.ts';

export const OPEN_USAGE = `Usage: ${CLI} [open]

Opens Bulbboard. On a Mac: the Bulbboard app, built into ~/Applications first when it is missing or out of
date (about 20 s, nothing is downloaded). Without the Xcode Command Line Tools, from npx or on Linux: the
server starts in the background and the page opens in your browser. On a first start the setup guide comes first.`;

/** How long the first ask may take whether a server of yours answers already (lsof on a busy Mac takes seconds). */
const FIRST_ASK_MS = 10_000;

/** The background server's log, in Bulbboard's folder beside the login item's server.log and the app's app-server.log. */
export const BACKGROUND_LOG = 'background-server.log';

/** How the docs (docs/install.md) and the terminal say to stop the background server: SIGTERM, which ends it as Ctrl+C does. */
export const STOP_COMMAND = "pkill -f 'bulbboard.mjs serve'";

/** The lines `bulbboard` prints; a test reads them as they are. */
export const SAID = {
  building: 'Building the Bulbboard app, about 20 s…',
  updating: 'Updating the Bulbboard app, about 20 s…',
  opened: 'Opened the Bulbboard app.',
  oldAppRuns: 'The app that runs now is the old build: choose Relaunch to use the new build in its menu bar.',
  started: `Started the Bulbboard server in the background: it runs until you log out (to stop it sooner: ${STOP_COMMAND}).`,
  npx: 'Bulbboard runs from npx, which keeps no Mac app, so it opens in your browser.',
  browser: (why: string) => `${why.replace(/[.\s]*$/, '.')} For now Bulbboard opens in your browser.`,
} as const;

/** The machine `bulbboard` acts on; tests pass a scratch home and fakes. */
export interface OpenDeps {
  os: NodeJS.Platform;
  home: string;
  /** Where the running code is (its mac/build-app.sh). */
  root: string;
  /** The install's stable folder (installKind.ts); null from npx, whose cache can go at any time. */
  stableRoot: string | null;
  env: NodeJS.ProcessEnv;
  run: Runner;
  print: (line: string) => void;
  /** Records this terminal's node, install and PATH in runtime.json for the app's server; why it could not, or null. */
  remember: () => Promise<string | null>;
  /** Starts `bulbboard serve` detached from this terminal; why it could not, or null. */
  startServer: () => string | null;
  /** The server and the browser, as `bulbboard setup` sees them. */
  opener: PageOpener;
  openWait?: OpenWait;
  /** Whether the app in ~/Applications runs now (an old build keeps running while it is rebuilt). */
  appRunning: () => Promise<boolean>;
}

/** The first line of a message, so a failure stays within the five lines. */
const firstLine = (text: string) => text.split('\n')[0] ?? '';

/** Builds the app when it is missing or stale, then opens it; a message when it could not (the browser then takes over). */
async function openTheApp(d: OpenDeps, stableRoot: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const remembered = await d.remember();
  if (remembered) d.print(firstLine(remembered));
  const state = await appState(d.home, stableRoot);
  if (!state.installed || state.stale) {
    d.print(state.installed ? SAID.updating : SAID.building);
    const running = state.installed && (await d.appRunning());
    const built = await buildApp({ home: d.home, root: d.root, stableRoot, env: d.env, run: d.run, os: 'darwin' });
    if (!built.ok) return { ok: false, message: `Could not build the app: ${firstLine(built.message)}` };
    if (running) d.print(SAID.oldAppRuns);
  }
  const problem = await openAppBundle(appBundle(d.home), d.run);
  if (problem) return { ok: false, message: `Could not open the app: ${problem}` };
  d.print(SAID.opened);
  return { ok: true };
}

/** The server in the background when none of yours answers, then the page in the browser. */
async function openInBrowser(d: OpenDeps): Promise<number> {
  if (!(await d.opener.answers(FIRST_ASK_MS))) {
    const problem = d.startServer();
    if (problem) {
      d.print(firstLine(problem));
      return 1;
    }
    d.print(SAID.started);
  }
  const said = await openWhenAnswering(d.opener, d.openWait);
  d.print(said);
  return said.startsWith('Opened') ? 0 : 1;
}

/** The runtime step of setup alone (runtime.json in Bulbboard's folder): nothing in ~/.claude or ~/Library. Why it failed, or null. */
export async function rememberRuntime(ctx: InstallContext): Promise<string | null> {
  try {
    const step = await runtimeStep(ctx);
    await step.apply?.();
    return null;
  } catch (err) {
    return `Could not record the runtime for the app: ${(err as Error).message}`;
  }
}

/** `bulbboard` and `bulbboard open`: resolves with the exit code. Never asks anything. */
export async function openBulbboard(d: OpenDeps): Promise<number> {
  if (d.os === 'darwin') {
    if (d.stableRoot === null) {
      d.print(SAID.npx);
    } else {
      const tools = await toolsProblem(d.env, d.run);
      if (tools === null) {
        const app = await openTheApp(d, d.stableRoot);
        if (app.ok) return 0;
        d.print(SAID.browser(app.message));
      } else {
        d.print(SAID.browser(tools));
      }
    }
  }
  return openInBrowser(d);
}

/**
 * Starts `node bin/bulbboard.mjs serve` of the install at `root` in a process group of its own, with no
 * terminal: closing the terminal leaves it running, a logout ends it. Its output goes to BACKGROUND_LOG.
 */
export function startInBackground(root: string, env: NodeJS.ProcessEnv, spawner: typeof spawn = spawn): string | null {
  const dir = appPaths(env).dir;
  let log: number;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    log = openSync(path.join(dir, BACKGROUND_LOG), 'a', 0o600);
  } catch (err) {
    return `Could not write the server's log in ${dir}: ${(err as Error).message}`;
  }
  try {
    const child = spawner(process.execPath, [path.join(root, 'bin', 'bulbboard.mjs'), 'serve'], {
      cwd: env.HOME ?? homedir(),
      env,
      detached: true,
      stdio: ['ignore', log, log],
    });
    // A failure to start shows as a server that never answers; the error itself must not end this command.
    child.on('error', () => {});
    child.unref();
    return null;
  } catch (err) {
    return `Could not start the Bulbboard server: ${(err as Error).message}`;
  } finally {
    closeSync(log);
  }
}

/**
 * Where `bulbboard` alone and `bulbboard open` go, the same for both: 'app' is openBulbboard (the Mac app, or the
 * page with a server in the background); 'url' the page of the server BULBBOARD_URL names, in the browser, as
 * before the app; 'usage' for `bulbboard` alone without a person at a terminal (a script or a session's tool);
 * null for any other command.
 */
export function openRoute(o: { command: string | undefined; urlSet: boolean; stdinTerminal: boolean; stdoutTerminal: boolean }): 'app' | 'url' | 'usage' | null {
  if (o.command !== undefined && o.command !== 'open') return null;
  if (o.command === undefined && !(o.stdinTerminal && o.stdoutTerminal)) return 'usage';
  return o.urlSet ? 'url' : 'app';
}

/** The real machine for the install at `root`. */
export function openDeps(root: string, env: NodeJS.ProcessEnv = process.env): OpenDeps {
  const home = homedir();
  const info = installInfo({ root, execPath: process.execPath });
  const executable = path.join(appBundle(home), 'Contents', 'MacOS', 'Bulbboard');
  return {
    os: process.platform,
    home,
    root,
    stableRoot: info.stableRoot,
    env,
    run: realRun,
    print: (line) => console.log(line),
    remember: async () => rememberRuntime(await installContext(root, env)),
    startServer: () => startInBackground(root, env),
    opener: pageOpener(env, realRun),
    appRunning: async () => (await realRun('/usr/bin/pgrep', ['-f', executable], { timeoutMs: 5_000 })).code === 0,
  };
}

/** `bulbboard open` (and `bulbboard` alone) for the install at `root`: resolves with the exit code. */
export async function openCli(argv: string[], root: string): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(OPEN_USAGE);
    return 0;
  }
  if (argv.length > 0) {
    console.error(`Unknown option ${argv[0]}.\n\n${OPEN_USAGE}`);
    return 2;
  }
  return openBulbboard(openDeps(root));
}
