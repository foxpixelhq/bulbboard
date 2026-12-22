// The Mac app as the server sees it (src/macApp.ts): the stamp in Info.plist against the source of the
// install (appStale), the build the page asks for, and the build itself. Every test has a home of its own;
// the build goes through a recorder, so no test compiles anything or touches ~/Applications.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { updateActions } from '../src/actions/updates.ts';
import { BUNDLE_ID } from '../src/brand.ts';
import type { ActionContext } from '../src/actions/context.ts';
import { APP_SOURCE_KEY, AppWatch, NO_TOOLS, SWIFTC_STAND_IN, appBundle, appState, buildApp, removeApp, sourceHash, toolsProblem } from '../src/macApp.ts';
import type { Runner } from '../src/run.ts';
import { Updater } from '../src/updates.ts';
import { result, scratch } from './helpers.ts';

/** An install with a mac/Bulbboard.swift, and a home that may hold the built app and a compiler. */
function world(withSwiftc = true) {
  const base = scratch(null, 'mac-app');
  const root = path.join(base, 'install');
  const home = path.join(base, 'home');
  const bin = path.join(base, 'bin');
  mkdirSync(path.join(root, 'mac'), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(root, 'mac', 'Bulbboard.swift'), 'print("v1")\n');
  writeFileSync(path.join(root, 'mac', 'build-app.sh'), '# the recorder runs it, nothing else does\n');
  if (withSwiftc) {
    writeFileSync(path.join(bin, 'swiftc'), '#!/bin/sh\nexit 0\n');
    chmodSync(path.join(bin, 'swiftc'), 0o755);
  }
  const env = { PATH: `${bin}:/nonexistent` };
  const calls: string[] = [];
  const stamp = (hash: string | null) => {
    const bundle = appBundle(home);
    mkdirSync(path.join(bundle, 'Contents'), { recursive: true });
    writeFileSync(path.join(bundle, 'Contents', 'Info.plist'), `<plist><dict>${hash ? `<key>BulbboardAppSource</key>\n<string>${hash}</string>` : ''}</dict></plist>`);
  };
  /** The recorder stands in for the build: it holds until `release()`, then succeeds or fails. */
  let release: () => void = () => {};
  let outcome: 'ok' | 'fail' = 'ok';
  let ran: () => void = () => {};
  /** The build has started: it starts after an async look at the script, which a busy machine answers any number of turns later. */
  const started = new Promise<void>((resolve) => (ran = resolve));
  const run: Runner = async (command, args) => {
    calls.push([command, ...args].join(' '));
    ran();
    await new Promise<void>((resolve) => (release = resolve));
    return outcome === 'ok' ? result({}) : result({ code: 1, stderr: 'error: cannot find the Swift SDK\nline two' });
  };
  return { root, home, env, calls, stamp, run, started, release: () => release(), fail: () => void (outcome = 'fail') };
}

/** Waits for the build to start, or for the watch to give up on it before it started (then the calls say nothing ran). */
async function buildStarted(w: ReturnType<typeof world>, watch: AppWatch): Promise<void> {
  await Promise.race([w.started, watch.settled()]);
  assert.equal(w.calls.length, 1, 'the build started');
}

/** An Updater with nothing but what the view needs; `app` is what src/main.ts passes it on a Mac. */
function bareUpdater(root: string, app?: ConstructorParameters<typeof Updater>[0]['app']) {
  return new Updater({
    root,
    current: '1.0.0',
    run: async () => result({ code: 1 }),
    cacheFile: path.join(root, 'cache.json'),
    recordFile: path.join(root, 'record.json'),
    uid: 501,
    pid: 1,
    startedAt: 0,
    saveTabs: async () => {},
    tabsRestored: () => true,
    detach: () => {},
    log: () => {},
    freezePage: async () => {},
    thawPage: () => {},
    ...(app ? { app } : {}),
  });
}

const watchOf = (w: ReturnType<typeof world>) => new AppWatch({ home: w.home, root: w.root, stableRoot: w.root, env: w.env, run: w.run, os: 'darwin' });
const appOf = (watch: AppWatch) => ({ stale: () => watch.stale, build: () => watch.view(), rebuild: () => watch.rebuild() });

describe('appStale in the update view', () => {
  it('is true when the hash in Info.plist is not the hash of mac/Bulbboard.swift, false when it is, false without an app', async () => {
    const w = world();
    const watch = watchOf(w);
    const updater = bareUpdater(w.root, appOf(watch));
    await watch.start();
    assert.equal(updater.view().appStale, false, 'no app: nothing to rebuild');
    assert.deepEqual(watch.macAppView(), { installed: false, problem: null }, 'state.macApp: no app yet, and this Mac can build it');

    w.stamp((await sourceHash(w.root))!);
    await watch.refresh();
    assert.equal(updater.view().appStale, false, 'built from this very source');
    assert.deepEqual(watch.macAppView(), { installed: true, problem: null }, 'state.macApp: installed');

    w.stamp('f'.repeat(64));
    await watch.refresh();
    assert.equal(updater.view().appStale, true, 'built from another source');

    // An update changes the source after the app was built from the old one: that is the case this is for.
    w.stamp((await sourceHash(w.root))!);
    writeFileSync(path.join(w.root, 'mac', 'Bulbboard.swift'), 'print("v2")\n');
    await watch.refresh();
    assert.equal(updater.view().appStale, true, 'the source moved on');
    watch.stop();
  });

  it('is false where there is no app to watch (Linux, or a server of an older main.ts)', () => {
    const view = bareUpdater('/nonexistent').view();
    assert.equal(view.appStale, false);
    assert.deepEqual(view.appBuild, { running: false, result: null });
  });
});

describe('Rebuild the app: the build the page asks for', () => {
  it('runs mac/build-app.sh into ~/Applications of this home, answers at once, and reports how it ended', async () => {
    const w = world();
    w.stamp('f'.repeat(64));
    const watch = watchOf(w);
    await watch.start();
    const updater = bareUpdater(w.root, appOf(watch));
    assert.equal(updater.view().appStale, true);

    const started = updater.rebuildApp();
    assert.deepEqual(started, { ok: true, message: 'Building the app. It takes about 20 seconds.' });
    assert.equal(updater.view().appBuild.running, true);
    const again = updater.rebuildApp();
    assert.equal(again.ok, false, 'one build at a time');
    if (!again.ok) assert.equal(again.code, 'busy');

    await buildStarted(w, watch);
    assert.deepEqual(w.calls, [`/bin/sh ${path.join(w.root, 'mac', 'build-app.sh')} --out ${path.join(w.home, 'Applications')} --root ${w.root}`]);
    // The build writes the stamp of the source it compiled; the recorder does it by hand.
    w.stamp((await sourceHash(w.root))!);
    w.release();
    await watch.settled();
    assert.equal(updater.view().appBuild.running, false);
    assert.equal(updater.view().appBuild.result?.ok, true);
    assert.equal(updater.view().appStale, false, 'looked at again after the build');
  });

  it('says why a build failed, with the last lines the script printed, and the app stays stale', async () => {
    const w = world();
    w.stamp('f'.repeat(64));
    w.fail();
    const watch = watchOf(w);
    await watch.start();
    const updater = bareUpdater(w.root, appOf(watch));
    updater.rebuildApp();
    await buildStarted(w, watch);
    w.release();
    await watch.settled();
    const view = updater.view();
    assert.equal(view.appBuild.result?.ok, false);
    assert.match(view.appBuild.result?.message ?? '', /error: cannot find the Swift SDK\nline two/);
    assert.equal(view.appStale, true);
  });

  it('refuses where there is no app to rebuild, and is the page’s action only', async () => {
    const updater = bareUpdater('/nonexistent');
    const refused = updater.rebuildApp();
    assert.equal(refused.ok, false);

    const actions = updateActions({ updater } as unknown as ActionContext);
    const action = actions['updates.rebuildApp']!;
    assert.notEqual(action.pageOnly, undefined, 'it runs a script of the install: a session may not ask for it');
    const answer = await action.run({ path: '/etc/passwd', command: 'rm -rf ~' }, { fromPage: true } as never);
    assert.equal(answer.status, 400, 'nothing in the request changes what runs');
  });
});

describe('toolsProblem: whether this Mac can build the app, never by running the stand-in swiftc', () => {
  it('trusts a swiftc of its own, asks xcode-select -p about /usr/bin/swiftc, and says NO_TOOLS without a compiler', async () => {
    const OWN = '/opt/swift/usr/bin';
    const CLT = '/Library/Developer/CommandLineTools';
    const XCODE = '/Applications/Xcode.app/Contents/Developer';
    const rows: Array<[string, string, { code: number; stdout: string } | null, string[], string | null]> = [
      // what, PATH, what xcode-select -p answers (null: never asked), files that exist, the problem
      ['no swiftc on PATH at all', '/nonexistent', null, [], NO_TOOLS],
      ['a toolchain of its own first on PATH', `${OWN}:/usr/bin`, null, [`${OWN}/swiftc`, SWIFTC_STAND_IN], null],
      ['the stand-in, no developer folder chosen (no tools)', '/usr/bin', { code: 2, stdout: '' }, [SWIFTC_STAND_IN], NO_TOOLS],
      ['the stand-in with the command line tools', '/usr/bin', { code: 0, stdout: `${CLT}\n` }, [SWIFTC_STAND_IN, `${CLT}/usr/bin/swiftc`], null],
      ['the stand-in with Xcode', '/usr/bin', { code: 0, stdout: `${XCODE}\n` }, [SWIFTC_STAND_IN, `${XCODE}/Toolchains/XcodeDefault.xctoolchain/usr/bin/swiftc`], null],
      ['the stand-in, the tools deleted since they were chosen', '/usr/bin', { code: 0, stdout: `${CLT}\n` }, [SWIFTC_STAND_IN], NO_TOOLS],
      ['the stand-in, a relative answer', '/usr/bin', { code: 0, stdout: 'usr\n' }, [SWIFTC_STAND_IN, 'usr/usr/bin/swiftc'], NO_TOOLS],
    ];
    for (const [what, PATH, answer, files, problem] of rows) {
      const ran: string[] = [];
      const run: Runner = async (command, args) => {
        ran.push([command, ...args].join(' '));
        return result(answer ?? { code: 1 });
      };
      // findSwiftc looks at PATH through the real file system: the fake's files stand in only where it can be told.
      const exists = (file: string) => files.includes(file);
      const env = { PATH };
      const found = await toolsProblem(env, run, exists, (name) => files.find((f) => path.basename(f) === name && PATH.split(':').includes(path.dirname(f))) ?? null);
      assert.equal(found, problem, what);
      assert.deepEqual(ran, answer ? ['/usr/bin/xcode-select -p'] : [], `${what}: only xcode-select -p is asked, and the stand-in is never run`);
    }
  });
});

describe('buildApp and removeApp', () => {
  it('stop before a script runs: not macOS, no swiftc, no script', async () => {
    const w = world(false);
    const base = { home: w.home, root: w.root, env: w.env, run: w.run };
    assert.deepEqual(await buildApp({ ...base, os: 'linux' }), { ok: false, message: 'The Bulbboard app is for macOS.' });
    const noSwiftc = await buildApp({ ...base, os: 'darwin' });
    assert.equal(noSwiftc.ok, false);
    assert.match(noSwiftc.message, /^The Xcode Command Line Tools are not installed, so the Bulbboard app cannot be built\. Install the command line tools \(xcode-select --install\), then run `bulbboard` again\.$/);
    const w2 = world();
    const noScript = await buildApp({ home: w2.home, root: path.join(w2.root, 'missing'), env: w2.env, run: w2.run, os: 'darwin' });
    assert.match(noScript.message, /build-app\.sh is missing/);
    assert.deepEqual(w.calls.concat(w2.calls), [], 'no script ran');
  });

  it('removes only Bulbboard.app', async () => {
    const w = world();
    w.stamp('a'.repeat(64));
    const other = path.join(w.home, 'Applications', 'Other.app');
    mkdirSync(other, { recursive: true });
    assert.match((await removeApp(w.home)).message, /^Removed /);
    assert.equal(existsSync(appBundle(w.home)), false);
    assert.ok(existsSync(other));
    assert.match((await removeApp(w.home)).message, /is not there/);
  });
});

describe('the Mac app build script, mac/build-app.sh', { skip: process.platform !== 'darwin' && 'the script is for macOS' }, () => {
  const projectRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');

  /** The tools the script calls that compile, draw and sign, as stand-ins that only make the file they are asked for. */
  function fakeTools(dir: string): void {
    const tool = (name: string, body: string) => {
      writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(path.join(dir, name), 0o755);
    };
    const lastAfter = (flag: string) => `out=; while [ $# -gt 0 ]; do [ "$1" = ${flag} ] && out="$2"; shift; done`;
    tool('swiftc', `printf '%s\\n' "$@" > "$0.args"; ${lastAfter('-o')}; : > "$out"`);
    tool('qlmanage', `${lastAfter('-o')}; : > "$out/icon.svg.png"`);
    tool('sips', `${lastAfter('--out')}; : > "$out"`);
    tool('iconutil', `${lastAfter('-o')}; : > "$out"`);
    tool('codesign', 'exit 0');
    tool('xattr', 'exit 0');
  }

  it('stamps the hash the server compares with, and the root it was given, into Info.plist', async () => {
    const base = scratch(null, 'build-script');
    const tools = path.join(base, 'tools');
    mkdirSync(tools);
    fakeTools(tools);
    const home = path.join(base, 'home');
    const out = path.join(home, 'Applications');
    const env = { PATH: `${tools}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
    const built = spawnSync('/bin/sh', [path.join(projectRoot, 'mac', 'build-app.sh'), '--out', out, '--root', '/opt/homebrew/opt/bulbboard/libexec'], { env, encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr + built.stdout);
    const plist = readFileSync(path.join(appBundle(home), 'Contents', 'Info.plist'), 'utf8');
    assert.match(plist, new RegExp(`<key>${APP_SOURCE_KEY}</key>\\s*<string>${await sourceHash(projectRoot)}</string>`));
    assert.match(plist, /<key>BulbboardRoot<\/key>\s*<string>\/opt\/homebrew\/opt\/bulbboard\/libexec<\/string>/);
    assert.deepEqual(await appState(home, projectRoot), { installed: true, stale: false }, 'what the script stamps is what the server compares with');
    assert.equal(existsSync(path.join(out, '.build')), false, 'the work folder is gone');
    const args = readFileSync(path.join(tools, 'swiftc.args'), 'utf8').split('\n');
    assert.match(args[args.indexOf('-target') + 1] ?? '', /^(arm64|x86_64)-apple-macos13\.0$/, 'compiled for macOS 13, the README\'s oldest: a newer API fails the build');
  });

  it('builds from an install whose folder name holds a quote: the path is data for node, never part of its source', () => {
    const base = scratch(null, 'build-quote');
    const tools = path.join(base, 'tools');
    mkdirSync(tools);
    fakeTools(tools);
    const install = path.join(base, "it's here");
    mkdirSync(path.join(install, 'mac'), { recursive: true });
    mkdirSync(path.join(install, 'src'));
    for (const file of ['package.json', 'mac/Bulbboard.swift', 'mac/icon.svg', 'mac/build-app.sh', 'src/brand.ts']) copyFileSync(path.join(projectRoot, file), path.join(install, file));
    const out = path.join(base, 'out');
    const env = { PATH: `${tools}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: base };
    const built = spawnSync('/bin/sh', [path.join(install, 'mac', 'build-app.sh'), '--out', out], { env, encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr + built.stdout);
    const version = (JSON.parse(readFileSync(path.join(projectRoot, 'package.json'), 'utf8')) as { version: string }).version;
    assert.match(readFileSync(path.join(out, 'Bulbboard.app', 'Contents', 'Info.plist'), 'utf8'), new RegExp(`<key>CFBundleShortVersionString</key>\\s*<string>${version.replaceAll('.', '\\.')}</string>`));
  });

  /** An install holding the build script and its sources, with the bundle ids in `brand` (src/brand.ts of a clone, lib/brand.js of a package). */
  function install(base: string, brand: { file: 'src/brand.ts' | 'lib/brand.js'; text: string }): string {
    const root = path.join(base, 'install');
    for (const dir of ['mac', 'src', 'lib']) mkdirSync(path.join(root, dir), { recursive: true });
    for (const file of ['package.json', 'mac/Bulbboard.swift', 'mac/icon.svg', 'mac/build-app.sh']) copyFileSync(path.join(projectRoot, file), path.join(root, file));
    writeFileSync(path.join(root, brand.file), brand.text);
    return root;
  }
  const ids = (current: string) => `export const BUNDLE_ID = ${JSON.stringify(current)};\n`;
  const idOf = (plist: string) => spawnSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], { encoding: 'utf8' }).stdout.trim();

  // The brand file the script reads (src/brand.ts of a clone, lib/brand.js of a package), and what was at the place before.
  const BUILDS: { name: string; brand: 'src/brand.ts' | 'lib/brand.js'; before?: string }[] = [
    { name: 'from a clone, into an empty folder', brand: 'src/brand.ts' },
    { name: 'from a package (lib/brand.js)', brand: 'lib/brand.js' },
    { name: 'over an app whose id is not ours', brand: 'src/brand.ts', before: 'org.example.other' },
  ];
  for (const row of BUILDS) {
    it(`writes the bundle id of src/brand.ts into Info.plist: ${row.name}`, () => {
      const base = scratch(null, 'build-bundle-id');
      const tools = path.join(base, 'tools');
      mkdirSync(tools);
      fakeTools(tools);
      const root = install(base, { file: row.brand, text: ids(BUNDLE_ID) });
      const out = path.join(base, 'Applications');
      const plist = path.join(out, 'Bulbboard.app', 'Contents', 'Info.plist');
      if (row.before) {
        mkdirSync(path.dirname(plist), { recursive: true });
        spawnSync('/usr/libexec/PlistBuddy', ['-c', `Add :CFBundleIdentifier string ${row.before}`, plist]);
      }
      const env = { PATH: `${tools}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: base };
      const built = spawnSync('/bin/sh', [path.join(root, 'mac', 'build-app.sh'), '--out', out], { env, encoding: 'utf8' });
      assert.equal(built.status, 0, built.stderr + built.stdout);
      assert.equal(idOf(plist), BUNDLE_ID);
      assert.match(built.stdout, /^Built .*\/Bulbboard\.app$/m);
    });
  }

  it('refuses a bundle id that could break Info.plist, before it builds anything', () => {
    const base = scratch(null, 'build-bad-id');
    const tools = path.join(base, 'tools');
    mkdirSync(tools);
    fakeTools(tools);
    const root = install(base, { file: 'src/brand.ts', text: ids('a</string>') });
    const out = path.join(base, 'out');
    const env = { PATH: `${tools}:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: base };
    const built = spawnSync('/bin/sh', [path.join(root, 'mac', 'build-app.sh'), '--out', out], { env, encoding: 'utf8' });
    assert.equal(built.status, 1);
    assert.match(built.stdout, /^No usable bundle id in /);
    assert.equal(existsSync(path.join(out, 'Bulbboard.app')), false);
  });

  it('refuses an option it does not know, before it builds anything', () => {
    const base = scratch(null, 'build-script-args');
    const run = spawnSync('/bin/sh', [path.join(projectRoot, 'mac', 'build-app.sh'), '--prefix', base], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stdout, /Unknown option --prefix/);
    assert.equal(existsSync(path.join(base, 'Bulbboard.app')), false);
  });
});
