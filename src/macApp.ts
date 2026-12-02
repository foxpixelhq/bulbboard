// The Mac app as a thing the package builds, from setup and from `bulbboard app [--remove]`:
// mac/build-app.sh compiles mac/Bulbboard.swift with the Swift compiler that
// comes with the command line tools (no network) into ~/Applications/Bulbboard.app, and stamps the
// SHA-256 of the source into Info.plist (BulbboardAppSource). The server compares that stamp with the
// file of the install it runs from, so the page can say "Rebuild the app" when an update changed it.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { CLI } from './brand.ts';
import { installInfo } from './installKind.ts';
import { whichIn } from './platform/index.ts';
import { type Runner, describeFailure, run } from './run.ts';

/** The key `mac/build-app.sh` writes into Info.plist. */
export const APP_SOURCE_KEY = 'BulbboardAppSource';

/** ~/Applications: where the app goes (no administrator needed, Spotlight and Launchpad find it). */
export const appsFolder = (home: string): string => path.join(home, 'Applications');
export const appBundle = (home: string): string => path.join(appsFolder(home), 'Bulbboard.app');
const infoPlist = (bundle: string): string => path.join(bundle, 'Contents', 'Info.plist');

/** An app build takes about 20 s; this is how long it may take before it is given up. */
export const BUILD_TIMEOUT_MS = 300_000;

/** The advice when there is no Swift compiler (docs/mac-app.md): `bulbboard` builds the app once the tools are there. */
export const SWIFTC_ADVICE = 'Install the command line tools (xcode-select --install), then run `bulbboard` again.';

/** Why the app cannot be built on this Mac: no Swift compiler. */
export const NO_TOOLS = `The Xcode Command Line Tools are not installed, so the Bulbboard app cannot be built. ${SWIFTC_ADVICE}`;

/** The Swift compiler on PATH, or null: macOS's /usr/bin/swiftc is a stand-in that asks to install the tools when they are missing. */
export const findSwiftc = (env: NodeJS.ProcessEnv): string | null => whichIn(env, 'swiftc');

/** macOS's stand-in: run without the tools, it opens the system's install dialog, so it is never run to find out. */
export const SWIFTC_STAND_IN = '/usr/bin/swiftc';

/** Where a developer folder keeps swiftc: the command line tools' own, or Xcode's toolchain. */
const DEVELOPER_SWIFTC = ['usr/bin/swiftc', 'Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc'];

/**
 * Why the app cannot be built here (NO_TOOLS), or null when a Swift compiler is there. A swiftc of its own
 * on PATH (a Swift.org toolchain) counts as it is. The stand-in is never run: `xcode-select -p` (which opens
 * no dialog) names the developer folder, and the stand-in works only when that folder holds a swiftc.
 */
export async function toolsProblem(
  env: NodeJS.ProcessEnv,
  run: Runner,
  exists: (file: string) => boolean = existsSync,
  which: (program: string) => string | null = (program) => whichIn(env, program),
): Promise<string | null> {
  const swiftc = which('swiftc');
  if (swiftc === null) return NO_TOOLS;
  if (path.resolve(swiftc) !== SWIFTC_STAND_IN) return null;
  const selected = await run('/usr/bin/xcode-select', ['-p'], { timeoutMs: 10_000 });
  const developer = selected.code === 0 ? selected.stdout.trim() : '';
  if (path.isAbsolute(developer) && DEVELOPER_SWIFTC.some((file) => exists(path.join(developer, file)))) return null;
  return NO_TOOLS;
}

/** The SHA-256 of the app's source in the install at `root`; null when the file is not there. */
export async function sourceHash(root: string): Promise<string | null> {
  try {
    return createHash('sha256').update(await readFile(path.join(root, 'mac', 'Bulbboard.swift'))).digest('hex');
  } catch {
    return null;
  }
}

/** What the app at `bundle` says it was built from: its hash, 'unstamped' for an app without one, null when there is no app. */
export async function builtFrom(bundle: string): Promise<string | 'unstamped' | null> {
  let plist: string;
  try {
    plist = await readFile(infoPlist(bundle), 'utf8');
  } catch {
    return null;
  }
  return new RegExp(`<key>${APP_SOURCE_KEY}</key>\\s*<string>([0-9a-f]{64})</string>`).exec(plist)?.[1] ?? 'unstamped';
}

export interface AppState {
  installed: boolean;
  /**
   * The app in ~/Applications was built from another Bulbboard.swift than the one in `root`, or from none
   * that it can say (built before the stamp): rebuilding is what makes it current. False without an app:
   * nobody asked for one, so there is nothing to rebuild.
   */
  stale: boolean;
}

/** Whether the app is installed in `home` and still matches the source in `root` (the install's stable folder). */
export async function appState(home: string, root: string): Promise<AppState> {
  const built = await builtFrom(appBundle(home));
  if (built === null) return { installed: false, stale: false };
  const now = await sourceHash(root);
  // No source to compare with (a package without mac/): nothing can be rebuilt either.
  if (now === null) return { installed: true, stale: false };
  return { installed: true, stale: built !== now };
}

export type AppResult = { ok: true; message: string } | { ok: false; message: string };

export interface BuildAppOptions {
  home: string;
  /** Where this install's mac/build-app.sh is (the running code). */
  root: string;
  /** The folder the app starts the server from: the stable one of a Homebrew install; `root` when absent. */
  stableRoot?: string;
  env: NodeJS.ProcessEnv;
  run: Runner;
  /** The system; process.platform when absent. */
  os?: NodeJS.Platform;
}

/** Builds ~/Applications/Bulbboard.app. Never throws: the reason is the message. */
export async function buildApp(o: BuildAppOptions): Promise<AppResult> {
  if ((o.os ?? process.platform) !== 'darwin') return { ok: false, message: 'The Bulbboard app is for macOS.' };
  const tools = await toolsProblem(o.env, o.run);
  if (tools) return { ok: false, message: tools };
  const script = path.join(o.root, 'mac', 'build-app.sh');
  try {
    await access(script);
  } catch {
    return { ok: false, message: `${script} is missing: this install holds no Mac app source.` };
  }
  const result = await o.run('/bin/sh', [script, '--out', appsFolder(o.home), '--root', o.stableRoot ?? o.root], { cwd: o.root, timeoutMs: BUILD_TIMEOUT_MS });
  if (result.code !== 0) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-6).join('\n');
    return { ok: false, message: `${describeFailure('Building the Bulbboard app', result, BUILD_TIMEOUT_MS)}${detail ? `\n${detail}` : ''}` };
  }
  return { ok: true, message: `Built ${appBundle(o.home)}. Quit the Bulbboard app if it is open, then open this one.` };
}

/** Takes ~/Applications/Bulbboard.app away; nothing else (settings and the login item are the app's own, and stay). */
export async function removeApp(home: string): Promise<AppResult> {
  const bundle = appBundle(home);
  if ((await builtFrom(bundle)) === null) return { ok: true, message: `${bundle} is not there.` };
  await rm(bundle, { recursive: true, force: true });
  return { ok: true, message: `Removed ${bundle}. Quit the app first if it was open: it keeps running until you do.` };
}

export const APP_USAGE = `Usage: ${CLI} app [--remove]

macOS: builds the Bulbboard app into ~/Applications with swiftc (about 20 s, nothing is downloaded).
  --remove   take the app away again; its settings stay`;

/** `bulbboard app [--remove]`: resolves with the exit code. */
export async function runApp(argv: string[], deps: BuildAppOptions): Promise<number> {
  const rest = argv.filter((a) => a !== '--remove');
  if (rest.length) {
    console.error(`Unknown option ${rest[0]}.\n\n${APP_USAGE}`);
    return 2;
  }
  const result = argv.includes('--remove') ? await removeApp(deps.home) : await buildApp(deps);
  (result.ok ? console.log : console.error)(result.message);
  return result.ok ? 0 : 1;
}

/** `bulbboard app [--remove]` for the install at `root`, on this machine. Resolves with the exit code. */
export async function appCli(argv: string[], root: string): Promise<number> {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(APP_USAGE);
    return 0;
  }
  const info = installInfo({ root, execPath: process.execPath });
  if (info.stableRoot === null) {
    console.error(`Bulbboard runs from npx, whose cache is deleted without notice, so an app built from it would stop working. Install it for good (npm i -g bulbboard, or brew install foxpixelhq/tap/bulbboard), then run ${CLI} app.`);
    return 1;
  }
  return runApp(argv, { home: homedir(), root, stableRoot: info.stableRoot, env: process.env, run });
}

// ---------- what the server knows about the app ----------

/** What the page says about the app (state.macApp, the setup guide in a browser): whether it is in ~/Applications, and why it cannot be built here. */
export interface MacAppView {
  installed: boolean;
  /** NO_TOOLS when this Mac has no Swift compiler; null when `bulbboard` can build the app. */
  problem: string | null;
}

/** What the page shows about a build of the app (UpdateView.appBuild). */
export interface AppBuildView {
  /** A build of the app, started from the page, runs now. */
  running: boolean;
  /** How the last one ended, until the next starts; null before any. */
  result: AppResult | null;
}

export interface AppWatchOptions {
  home: string;
  /** Where this install's mac/build-app.sh is. */
  root: string;
  /** The install's stable folder (a Homebrew one's opt path): whose mac/Bulbboard.swift the app is compared with. */
  stableRoot: string;
  env: NodeJS.ProcessEnv;
  run: Runner;
  /** The system the build asks about; process.platform when absent (tests pass 'darwin'). */
  os?: NodeJS.Platform;
  /** Between looks at ~/Applications/Bulbboard.app and the source (two small reads). */
  everyMs?: number;
}

/**
 * Whether the app in ~/Applications was built from the source this install has now, looked at every
 * minute and after a build; and the build from the page ("Rebuild the app" does what `bulbboard app` does).
 */
export class AppWatch {
  #o: Required<AppWatchOptions>;
  #state: AppState = { installed: false, stale: false };
  #tools: string | null = null;
  #job: Promise<void> | null = null;
  #result: AppResult | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: AppWatchOptions) {
    this.#o = { everyMs: 60_000, os: process.platform, ...options };
  }

  async start(): Promise<void> {
    await this.refresh();
    this.#timer = setInterval(() => void this.refresh(), this.#o.everyMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async refresh(): Promise<void> {
    this.#state = await appState(this.#o.home, this.#o.stableRoot);
    this.#tools = await toolsProblem(this.#o.env, this.#o.run);
  }

  macAppView(): MacAppView {
    return { installed: this.#state.installed, problem: this.#tools };
  }

  get stale(): boolean {
    return this.#state.stale;
  }

  view(): AppBuildView {
    return { running: this.#job !== null, result: this.#result };
  }

  /** Starts the build and answers at once; the page reads the outcome from view(). One build at a time. */
  rebuild(): AppResult {
    if (this.#job) return { ok: false, message: 'The app is being built already.' };
    this.#result = null;
    this.#job = buildApp({ home: this.#o.home, root: this.#o.root, stableRoot: this.#o.stableRoot, env: this.#o.env, run: this.#o.run, os: this.#o.os })
      .then(async (built) => {
        this.#result = built;
        await this.refresh();
      })
      .finally(() => {
        this.#job = null;
      });
    return { ok: true, message: 'Building the app. It takes about 20 seconds.' };
  }

  /** The build that runs now, for tests. */
  async settled(): Promise<void> {
    await this.#job;
  }
}
