// `bulbboard` alone and `bulbboard open` (src/openApp.ts): the Mac app, built when it is missing or stale and
// only brought to the front when it is current; the page in the browser with a server in the background
// without the command line tools. Every test has a home of its own and a recorder for the build, open and
// xcode-select: nothing here compiles, opens an app or touches ~/Applications or ~/Library.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { InstallContext } from '../src/install.ts';
import { NO_TOOLS, appBundle, sourceHash } from '../src/macApp.ts';
import { BACKGROUND_LOG, type OpenDeps, SAID, openBulbboard, openRoute, rememberRuntime, startInBackground } from '../src/openApp.ts';
import type { Runner } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const NODE = '/Users/ada/.nvm/versions/node/v24.3.0/bin/node';

type AppAt = 'none' | 'current' | 'stale';

interface Row {
  what: string;
  os?: NodeJS.Platform;
  /** npx: no stable folder, so no app. */
  npx?: boolean;
  /** A swiftc of its own on PATH (the tools are there), or only what /usr/bin holds. */
  tools: boolean;
  app: AppAt;
  appRuns?: boolean;
  serverUp: boolean;
  buildFails?: boolean;
  lines: string[];
  builds: number;
  opensApp: boolean;
  startsServer: boolean;
  opensPage: boolean;
  code: number;
}

/** A scratch home, a recorder for every program `bulbboard` runs, and the server and browser as fakes. */
async function world(row: Row) {
  const home = scratch(null, 'open-app');
  const bin = path.join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  if (row.tools) {
    writeFileSync(path.join(bin, 'swiftc'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'swiftc'), 0o755);
  }
  const env = { HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: row.tools ? `${bin}:/usr/bin` : '/usr/bin' };
  const stamp = (hash: string) => {
    mkdirSync(path.join(appBundle(home), 'Contents'), { recursive: true });
    writeFileSync(path.join(appBundle(home), 'Contents', 'Info.plist'), `<plist><dict><key>BulbboardAppSource</key>\n<string>${hash}</string></dict></plist>`);
  };
  const source = (await sourceHash(projectRoot))!;
  if (row.app === 'current') stamp(source);
  if (row.app === 'stale') stamp('f'.repeat(64));
  const ran: string[][] = [];
  const run: Runner = async (command, args) => {
    ran.push([command, ...args]);
    if (command === '/bin/sh') {
      // The build: mac/build-app.sh stamps the source it was built from.
      if (row.buildFails) return result({ code: 1, stderr: 'error: cannot find the Swift SDK\nline two' });
      stamp(source);
      return result({});
    }
    if (command === '/usr/bin/xcode-select') return result({ code: 2, stderr: 'xcode-select: error: unable to get active developer directory' });
    return result({});
  };
  const seen = { started: 0, opened: 0, asks: 0 };
  let up = row.serverUp;
  const ctx: InstallContext = {
    home,
    projectRoot,
    env,
    gitName: null,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    portBusy: async () => false,
    uid: 501,
    node: NODE,
    os: 'darwin',
  };
  const lines: string[] = [];
  const deps: OpenDeps = {
    os: row.os ?? 'darwin',
    home,
    root: projectRoot,
    stableRoot: row.npx ? null : projectRoot,
    env,
    run,
    print: (line) => lines.push(line),
    remember: () => rememberRuntime(ctx),
    startServer: () => {
      seen.started++;
      up = true;
      return null;
    },
    opener: {
      answers: async () => {
        seen.asks++;
        return up;
      },
      open: async () => {
        seen.opened++;
        return null;
      },
    },
    openWait: { waitMs: 3_000, pauseMs: 1_000, now: () => 0, sleep: async () => {} },
    appRunning: async () => row.appRuns === true,
  };
  return { home, env, deps, ran, seen, lines };
}

const OPENED_PAGE = 'Opened the page in your browser.';

describe('bulbboard, alone or as open', () => {
  it('opens the app, built only when missing or stale, or the page with a server in the background; at most five lines, no question', async () => {
    const rows: Row[] = [
      {
        what: 'a first run on a Mac with the tools: built, then opened',
        tools: true, app: 'none', serverUp: false,
        lines: [SAID.building, SAID.opened], builds: 1, opensApp: true, startsServer: false, opensPage: false, code: 0,
      },
      {
        what: 'a second run, the app current and the server up: only brought to the front',
        tools: true, app: 'current', serverUp: true,
        lines: [SAID.opened], builds: 0, opensApp: true, startsServer: false, opensPage: false, code: 0,
      },
      {
        what: 'after brew upgrade, the app built from another Bulbboard.swift: built again',
        tools: true, app: 'stale', serverUp: false,
        lines: [SAID.updating, SAID.opened], builds: 1, opensApp: true, startsServer: false, opensPage: false, code: 0,
      },
      {
        what: 'stale while the old build runs: it says how to relaunch',
        tools: true, app: 'stale', appRuns: true, serverUp: true,
        lines: [SAID.updating, SAID.oldAppRuns, SAID.opened], builds: 1, opensApp: true, startsServer: false, opensPage: false, code: 0,
      },
      {
        what: 'the build fails: the browser takes over',
        tools: true, app: 'none', serverUp: false, buildFails: true,
        lines: [SAID.building, SAID.browser('Could not build the app: Building the Bulbboard app exited with code 1: error: cannot find the Swift SDK'), SAID.started, OPENED_PAGE],
        builds: 1, opensApp: false, startsServer: true, opensPage: true, code: 0,
      },
      {
        what: 'no command line tools: no build, the server in the background, the page in the browser',
        tools: false, app: 'none', serverUp: false,
        lines: [SAID.browser(NO_TOOLS), SAID.started, OPENED_PAGE], builds: 0, opensApp: false, startsServer: true, opensPage: true, code: 0,
      },
      {
        what: 'no command line tools, a server of yours up already: only the page',
        tools: false, app: 'none', serverUp: true,
        lines: [SAID.browser(NO_TOOLS), OPENED_PAGE], builds: 0, opensApp: false, startsServer: false, opensPage: true, code: 0,
      },
      {
        what: 'from npx: no app, the browser',
        npx: true, tools: true, app: 'none', serverUp: false,
        lines: [SAID.npx, SAID.started, OPENED_PAGE], builds: 0, opensApp: false, startsServer: true, opensPage: true, code: 0,
      },
      {
        what: 'Linux: the browser, without a word about the app',
        os: 'linux', tools: true, app: 'none', serverUp: false,
        lines: [SAID.started, OPENED_PAGE], builds: 0, opensApp: false, startsServer: true, opensPage: true, code: 0,
      },
    ];
    for (const row of rows) {
      const { home, env, deps, ran, seen, lines } = await world(row);
      const code = await openBulbboard(deps);
      assert.equal(code, row.code, `${row.what}: ${lines.join(' | ')}`);
      assert.deepEqual(lines, row.lines, row.what);
      assert.ok(lines.length <= 5, `${row.what}: ${lines.length} lines`);
      assert.equal(ran.filter(([c]) => c === '/bin/sh').length, row.builds, `${row.what}: builds`);
      if (row.builds) assert.deepEqual(ran.find(([c]) => c === '/bin/sh')!.slice(1), [path.join(projectRoot, 'mac', 'build-app.sh'), '--out', path.join(home, 'Applications'), '--root', projectRoot], row.what);
      assert.deepEqual(ran.filter(([c]) => c === '/usr/bin/open'), row.opensApp ? [['/usr/bin/open', appBundle(home)]] : [], `${row.what}: the app opened`);
      assert.equal(seen.started, row.startsServer ? 1 : 0, `${row.what}: a server started in the background`);
      assert.equal(seen.opened, row.opensPage ? 1 : 0, `${row.what}: the page opened`);
      // Never the stand-in (its install dialog), never launchd: the server is the app's child, or the background one.
      assert.ok(!ran.some(([c]) => c === '/usr/bin/swiftc' || c === 'swiftc'), `${row.what}: the stand-in swiftc never ran`);
      assert.ok(!ran.some(([c]) => /launchctl/.test(c!)), `${row.what}: no launchctl`);
      assert.equal(existsSync(path.join(home, 'Library', 'LaunchAgents')), false, `${row.what}: no LaunchAgent`);
      assert.equal(existsSync(path.join(home, '.claude')), false, `${row.what}: nothing in ~/.claude`);
      // The app starts its server from what this terminal recorded; nothing is recorded where there is no app to read it.
      const runtime = path.join(env.BULBBOARD_HOME, 'runtime.json');
      if (row.opensApp || row.buildFails) {
        const saved = JSON.parse(readFileSync(runtime, 'utf8')) as { root: string; path: string };
        assert.equal(saved.root, projectRoot, `${row.what}: runtime.json names the install`);
        assert.equal((statSync(runtime).mode & 0o777).toString(8), '600', row.what);
      } else {
        assert.equal(existsSync(runtime), false, `${row.what}: no runtime.json`);
      }
    }
  });

  it('alone and as open take one route: BULBBOARD_URL’s page for both, and alone only for a person at a terminal', () => {
    const rows: Array<[string | undefined, boolean, boolean, boolean, ReturnType<typeof openRoute>]> = [
      // command, BULBBOARD_URL set, stdin a terminal, stdout a terminal, the route
      [undefined, false, true, true, 'app'],
      ['open', false, true, true, 'app'],
      ['open', false, false, false, 'app'],
      [undefined, true, true, true, 'url'],
      ['open', true, true, true, 'url'],
      ['open', true, false, false, 'url'],
      [undefined, false, false, true, 'usage'],
      [undefined, false, true, false, 'usage'],
      [undefined, true, false, false, 'usage'],
      ['sessions', true, true, true, null],
    ];
    for (const [command, urlSet, stdinTerminal, stdoutTerminal, route] of rows) {
      assert.equal(openRoute({ command, urlSet, stdinTerminal, stdoutTerminal }), route, `${command ?? '(alone)'}, URL ${urlSet}, stdin ${stdinTerminal}, stdout ${stdoutTerminal}`);
    }
  });
});

describe('startInBackground', () => {
  it('starts bulbboard serve in a group of its own, with no terminal, its output in a private log, and lets it run on', () => {
    const home = scratch(null, 'open-background');
    const env = { HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard') };
    const calls: Array<{ command: string; args: readonly string[]; options: Record<string, unknown>; unref: boolean }> = [];
    const spawner = ((command: string, args: readonly string[], options: Record<string, unknown>) => {
      const call = { command, args, options, unref: false };
      calls.push(call);
      return Object.assign(new EventEmitter(), { unref: () => void (call.unref = true) });
    }) as unknown as Parameters<typeof startInBackground>[2];
    assert.equal(startInBackground(projectRoot, env, spawner), null);
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call!.command, process.execPath);
    assert.deepEqual(call!.args, [path.join(projectRoot, 'bin', 'bulbboard.mjs'), 'serve']);
    assert.equal(call!.options.detached, true, 'its own process group: closing the terminal leaves it running');
    const stdio = call!.options.stdio as unknown[];
    assert.equal(stdio[0], 'ignore', 'no terminal to read from');
    assert.equal(typeof stdio[1], 'number', 'output to the log');
    assert.equal(stdio[1], stdio[2]);
    assert.equal(call!.unref, true, 'this command ends without waiting for it');
    const log = path.join(env.BULBBOARD_HOME, BACKGROUND_LOG);
    assert.equal((statSync(log).mode & 0o777).toString(8), '600');
  });
});

describe('the two commands the docs promise', () => {
  it('README, docs/install.md and the formula’s caveats give brew install and bulbboard; README names no setup option', () => {
    const read = (file: string) => readFileSync(path.join(projectRoot, file), 'utf8');
    const TWO = '```sh\nbrew install foxpixelhq/tap/bulbboard\nbulbboard\n```';
    for (const file of ['README.md', 'docs/install.md']) assert.ok(read(file).includes(TWO), `${file}: the two commands`);
    const caveats = /def caveats\n([\s\S]*?)\n {2}end/.exec(read('scripts/formula.rb.tmpl'))?.[1] ?? '';
    assert.match(caveats, /^ {8}bulbboard$/m, 'the caveats: bulbboard on a line of its own');
    assert.doesNotMatch(caveats, /^ {8}bulbboard setup/m, 'the caveats: no setup step after the install');
    assert.doesNotMatch(read('README.md'), /setup --(yes|dry-run|remove)/, 'README: the script options live in docs/install.md');
  });
});
