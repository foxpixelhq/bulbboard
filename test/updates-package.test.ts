// The updater of a Homebrew or npm install: it learns of a newer version from
// the npm registry, and Update opens a terminal tab whose command the server fixes. Driven with a fake registry,
// a fake terminal opener and a fake launchctl; the folders are real, in the temp folder.
import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, existsSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { terminalActions } from '../src/actions/terminals.ts';
import { updateActions } from '../src/actions/updates.ts';
import type { ActionContext } from '../src/actions/context.ts';
import type { InstallInfo, InstallKind } from '../src/installKind.ts';
import { REGISTRY_URL, type RegistryFetch, TAP_FORMULA_URL, versionUrl } from '../src/registry.ts';
import type { Runner } from '../src/run.ts';
import { TerminalManager, type TerminalInfo, type TerminalRefusal, type TerminalSpec } from '../src/terminals.ts';
import { Updater, type UpdateView, releaseBaseOf } from '../src/updates.ts';
import { fakePtys, result, scratch } from './helpers.ts';

const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'bulbboard', version: '1.3.0', engines: { node: '>=24.3' }, bulbboard: { claudeCode: '2.1.330' }, ...over });
/** The tap's formula of a version, as scripts/formula.rb.tmpl renders it (only what parseFormula reads matters). */
const formula = (version: string) =>
  `class Bulbboard < Formula\n  desc "x"\n  url "https://github.com/foxpixelhq/bulbboard/releases/download/v${version}/bulbboard-${version}.tgz"\n  sha256 "${'f'.repeat(64)}"\n  livecheck do\n    url :stable\n  end\nend\n`;
const PID = 4242;
const HOME = '/home/dev';
const HOUR = 3_600_000;

function fakeInstall(kind: InstallKind, { current = '1.2.0', writable = true, claude = '2.1.340' as string | null, npmPrefix = null as string | null, loginPid = PID as number | null, checkEnabled = true, npmPrefixCode = 0 } = {}) {
  const base = scratch(null, 'pkg');
  const prefix = path.join(base, 'prefix');
  // Where the files are: Cellar for brew (gone after an upgrade), the opt link for what is saved, lib/node_modules for npm.
  const root =
    kind === 'homebrew' ? path.join(prefix, 'Cellar', 'bulbboard', current, 'libexec', 'lib', 'node_modules', 'bulbboard') : kind === 'npm' ? path.join(prefix, 'lib', 'node_modules', 'bulbboard') : path.join(base, 'somewhere', 'bulbboard');
  const stableRoot = kind === 'homebrew' ? path.join(prefix, 'opt', 'bulbboard', 'libexec', 'lib', 'node_modules', 'bulbboard') : root;
  for (const dir of new Set([root, stableRoot])) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bulbboard', version: current }));
  }
  const install: InstallInfo = { kind, root, stableRoot, node: '/usr/bin/node', script: `${stableRoot}/bin/bulbboard.mjs` };

  const state = {
    reply: { status: 200, body: manifest() } as { status: number; body: string } | Error,
    /** What the tap's formula answers; null: a formula of the registry's version. */
    formula: null as { status: number; body: string } | Error | null,
    gets: [] as string[],
    writable,
    claude,
    npmPrefix: npmPrefix ?? prefix,
    tabs: [] as TerminalSpec[],
    /** What last-update.json held when the tab was opened (null: not there yet). */
    recordAtOpen: undefined as string | null | undefined,
    openRefusal: null as TerminalRefusal | null,
    saved: 0,
    calls: [] as string[],
    /** The folder each `npm prefix -g` ran in. */
    prefixCwds: [] as Array<string | undefined>,
    npmPrefixCode,
    /** What a restart would cut off right now: empty means it is safe. */
    blockers: [] as string[],
    logged: [] as string[],
    loginPid,
    enabled: checkEnabled,
    recordFile: path.join(base, 'last-update.json'),
    cacheFile: path.join(base, 'updates.json'),
    now: 1_800_000_000_000,
  };
  const registry: RegistryFetch = async (url) => {
    state.gets.push(url);
    // The tap's formula: the one a test set, else one of the version the registry answers with (the tap has caught up).
    if (url === TAP_FORMULA_URL) {
      if (state.formula instanceof Error) throw state.formula;
      if (state.formula) return state.formula;
      const said = state.reply instanceof Error ? null : (JSON.parse(state.reply.body) as { version?: unknown }).version;
      return { status: 200, body: formula(typeof said === 'string' ? said : '0.0.0') };
    }
    if (state.reply instanceof Error) throw state.reply;
    return state.reply;
  };
  const run: Runner = async (command, args, opts) => {
    state.calls.push([command, ...args].join(' '));
    if (command === 'launchctl') {
      return state.loginPid === null ? result({ code: 113, stderr: 'Could not find service' }) : result({ stdout: `gui/501/com.bulbboard.server = {\n\tstate = running\n\tpid = ${state.loginPid}\n}\n` });
    }
    // npm prefix -g: where this npm would install.
    if (args.join(' ') === 'prefix -g') {
      state.prefixCwds.push(opts?.cwd);
      return state.npmPrefixCode === 0 ? result({ stdout: `${state.npmPrefix}\n` }) : result({ code: state.npmPrefixCode, stderr: 'npm ERR! prefix failed' });
    }
    return result({ code: 1, stderr: `fake: ${command} ${args.join(' ')}` });
  };
  let opened = 0;
  const make = () =>
    new Updater({
      root,
      install,
      current,
      run,
      registry,
      cacheFile: state.cacheFile,
      recordFile: state.recordFile,
      uid: 501,
      pid: PID,
      os: 'darwin',
      startedAt: state.now,
      saveTabs: async () => {
        state.saved++;
        state.calls.push('save tabs');
      },
      tabsRestored: () => true,
      detach: (command, args) => void state.calls.push(`detach ${[command, ...args].join(' ')}`),
      log: (line) => void state.logged.push(line),
      freezePage: async () => {},
      thawPage: () => {},
      home: HOME,
      restartBlockers: () => state.blockers,
      pendingEveryMs: 5000,
      checkEnabled: () => state.enabled,
      claudeVersion: async () => state.claude,
      writable: async () => state.writable,
      releaseBase: 'https://github.com/foxpixelhq/bulbboard',
      openUpdateTab: (spec): TerminalInfo | TerminalRefusal => {
        state.recordAtOpen = existsSync(state.recordFile) ? readFileSync(state.recordFile, 'utf8') : null;
        if (state.openRefusal) return state.openRefusal;
        state.tabs.push(spec);
        return { id: `tab-${++opened}`, kind: 'update', label: spec.label, target: null, cwd: null, exited: false, exitCode: null, createdAt: state.now };
      },
      nodeVersion: '24.11.0',
      npm: '/usr/bin/npm',
      now: () => state.now,
      restartDelayMs: 0,
    });
  const updater = make();
  return { updater, state, install, prefix, make, tick: (ms: number) => void (state.now += ms) };
}

const latest = (v: UpdateView) => v.latest && { version: v.latest.version, source: v.latest.source, url: v.latest.url };
const writeVersion = (dir: string, version: string) => writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bulbboard', version }));

describe('the check of a brew or npm install reads the registry', () => {
  for (const [kind, gets] of [
    ['homebrew', [TAP_FORMULA_URL, versionUrl('1.3.0')]],
    ['npm', [REGISTRY_URL]],
  ] as const) {
    it(`${kind}: a higher version is an offer with the link to its GitHub Release; ${gets.length} GET, no git`, async () => {
      const { updater, state } = fakeInstall(kind);
      await updater.check('manual');
      assert.deepEqual(state.gets, gets);
      assert.deepEqual(latest(updater.view()), { version: '1.3.0', source: 'registry', url: 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0' });
      assert.equal(updater.view().source, 'registry');
      assert.equal(updater.view().origin, null);
      assert.equal(updater.view().problem, null);
      assert.ok(!state.calls.some((c) => c.startsWith('git ')), 'no git for a package install');
      assert.equal(updater.view().refusal, null);
    });
  }

  it("homebrew: the newest version is the one its tap's formula has, not npm's latest, and npm is asked only for that version", async () => {
    const offered = (v: UpdateView) => v.latest?.version ?? null;
    // The tap, npm's answer for the version the tap names, then what the check shows and asks.
    const rows: Array<[string, { status: number; body: string } | Error, { status: number; body: string }, { offer: string | null; gets: string[]; refusal?: RegExp; problem?: RegExp }]> = [
      // 2026-12-02: npm had 1.0.4 at 11:44 UTC and the tap only at ~11:58; brew then said "already installed".
      ['npm ahead of the tap: nothing to offer, and npm is not asked', { status: 200, body: formula('1.2.0') }, { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL] }],
      ['the tap has it: npm says which Node it needs', { status: 200, body: formula('1.3.0') }, { status: 200, body: manifest() }, { offer: '1.3.0', gets: [TAP_FORMULA_URL, versionUrl('1.3.0')] }],
      ['the tap behind the running version', { status: 200, body: formula('1.1.0') }, { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL], refusal: /^Homebrew's newest \(1\.1\.0\) is older than the 1\.2\.0 that runs/ }],
      ['a tap without the formula', { status: 200, body: '<html>Not Found</html>' }, { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL], refusal: /not the bulbboard formula/ }],
      ['a formula of a pre-release', { status: 200, body: formula('1.3.0-rc.1') }, { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL], refusal: /bulbboard "1\.3\.0-rc\.1", which is not a plain X\.Y\.Z/ }],
      ['the tap answering 404', { status: 404, body: '' }, { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL], problem: /^Homebrew's tap answered 404$/ }],
      ['the tap unreachable', new Error('getaddrinfo ENOTFOUND raw.githubusercontent.com'), { status: 200, body: manifest() }, { offer: null, gets: [TAP_FORMULA_URL], problem: /ENOTFOUND raw\.githubusercontent\.com/ }],
      ['a version npm does not have', { status: 200, body: formula('1.3.0') }, { status: 404, body: '' }, { offer: null, gets: [TAP_FORMULA_URL, versionUrl('1.3.0')], refusal: /^Homebrew's tap has 1\.3\.0, and the npm registry has no 1\.3\.0/ }],
      ['npm answering for another version', { status: 200, body: formula('1.3.0') }, { status: 200, body: manifest({ version: '1.4.0' }) }, { offer: null, gets: [TAP_FORMULA_URL, versionUrl('1.3.0')], refusal: /answered with 1\.4\.0, so Bulbboard does not offer it/ }],
    ];
    for (const [what, tap, npm, want] of rows) {
      const { updater, state } = fakeInstall('homebrew');
      state.formula = tap;
      state.reply = npm;
      await updater.check('manual');
      const view = updater.view();
      assert.equal(offered(view), want.offer, what);
      assert.deepEqual(state.gets, want.gets, what);
      if (want.refusal) assert.match(view.refusal ?? 'none', want.refusal, what);
      else assert.equal(view.refusal, null, what);
      if (want.problem) assert.match(view.fetchProblem ?? 'none', want.problem, what);
      else assert.equal(view.fetchProblem, null, what);
      if (want.offer) assert.equal(view.latest?.node?.range, '>=24.3', `${what}: the Node from npm's manifest of that version`);
      // What the tap said is what the cache keeps, marked as the tap's.
      assert.equal((JSON.parse(readFileSync(state.cacheFile, 'utf8')) as { from?: string }).from, 'tap', what);
    }
  });

  it("homebrew: a cache of npm's latest from before the tap was read is forgotten, and the first check asks the tap at once", async () => {
    const { state, make } = fakeInstall('homebrew');
    // What a 1.0.4 server kept: npm's latest, read a minute ago.
    writeFileSync(state.cacheFile, JSON.stringify({ triedAt: state.now - 60_000, fetchedAt: state.now - 60_000, problem: null, registry: { version: '1.4.0', node: '>=24.3', claudeCode: null, lastSecurityFix: null }, refusal: null }));
    state.formula = { status: 200, body: formula('1.3.0') };
    const updater = make();
    await updater.load();
    await updater.check('local');
    assert.equal(updater.view().latest, null, "npm's 1.4.0 is not offered: brew cannot install it");
    assert.deepEqual(state.gets, []);
    await updater.check('auto');
    assert.deepEqual(state.gets, [TAP_FORMULA_URL, versionUrl('1.3.0')], 'asked at once, not six hours after the old try');
    assert.equal(updater.view().latest?.version, '1.3.0');
    // An npm install keeps such a cache: it is npm's latest, its own source.
    const npm = fakeInstall('npm');
    writeFileSync(npm.state.cacheFile, JSON.stringify({ triedAt: npm.state.now - 60_000, fetchedAt: npm.state.now - 60_000, problem: null, registry: { version: '1.4.0', node: '>=24.3', claudeCode: null, lastSecurityFix: null }, refusal: null }));
    const kept = npm.make();
    await kept.load();
    await kept.check('auto');
    assert.deepEqual(npm.state.gets, [], 'not asked again within six hours');
    assert.equal(kept.view().latest?.version, '1.4.0');
  });

  it('says nothing for the same version, and names why for a lower one, a pre-release and a Node that does not fit', async () => {
    const { updater, state } = fakeInstall('homebrew');
    const refusals: Array<[string, RegExp | null]> = [
      [manifest({ version: '1.2.0' }), null],
      [manifest({ version: '1.1.0' }), /1\.1\.0.*older than.*1\.2\.0/s],
      [manifest({ version: '1.0.0-rc.1' }), /plain X\.Y\.Z/],
      [manifest({ version: '2.0.0', engines: { node: '>=26' } }), /2\.0\.0 needs Node >=26.*24\.11\.0/s],
    ];
    for (const [body, reason] of refusals) {
      state.reply = { status: 200, body };
      state.now += 2 * 60_000;
      await updater.check('manual');
      assert.equal(updater.view().latest, null, body);
      if (reason === null) assert.equal(updater.view().refusal, null);
      else assert.match(updater.view().refusal ?? 'none', reason, body);
    }
    const refused = await updater.apply('2.0.0');
    assert.equal(refused.ok, false, 'there is no offer to update to');
  });

  it('keeps the same cadence and cache as the git fetch: every 6 hours, Check now once a minute, kept across a restart', async () => {
    const { updater, state, make, tick } = fakeInstall('npm');
    await updater.check('auto');
    assert.equal(state.gets.length, 1);
    tick(HOUR);
    await updater.check('auto');
    assert.equal(state.gets.length, 1, 'an hourly check reads what it has');
    assert.equal(updater.view().latest?.version, '1.3.0');
    tick(10_000);
    await updater.check('manual');
    assert.equal(state.gets.length, 2, 'Check now reads at once when the last try was long ago');
    tick(10_000);
    await updater.check('manual');
    assert.equal(state.gets.length, 2, 'but not again within a minute of that');
    tick(70_000);
    await updater.check('manual');
    assert.equal(state.gets.length, 3);
    tick(6 * HOUR);
    await updater.check('auto');
    assert.equal(state.gets.length, 4, 'six hours after the last try');
    const saved = JSON.parse(readFileSync(state.cacheFile, 'utf8')) as Record<string, unknown>;
    assert.equal(saved.triedAt, state.now);
    assert.deepEqual(saved.registry, { version: '1.3.0', node: '>=24.3', claudeCode: '2.1.330', lastSecurityFix: null });

    const restarted = make();
    await restarted.load();
    await restarted.check('local');
    assert.equal(state.gets.length, 4, 'a restart does not fetch again');
    assert.equal(restarted.view().latest?.version, '1.3.0', 'the offer survives it');
  });

  it('when the registry cannot be reached the page says so calmly and keeps the last good offer', async () => {
    const { updater, state, tick } = fakeInstall('npm');
    await updater.check('manual');
    state.reply = new Error('getaddrinfo ENOTFOUND registry.npmjs.org');
    tick(7 * HOUR);
    await updater.check('auto');
    const view = updater.view();
    assert.match(view.fetchProblem ?? '', /ENOTFOUND/);
    assert.equal(view.latest?.version, '1.3.0');
    state.reply = { status: 503, body: 'down' };
    tick(7 * HOUR);
    await updater.check('auto');
    assert.match(updater.view().fetchProblem ?? '', /503/);
    state.reply = { status: 302, body: '' };
    tick(7 * HOUR);
    await updater.check('auto');
    assert.match(updater.view().fetchProblem ?? '', /302/, 'a redirect is a problem, not a manifest');
  });

  it('"Check for updates" off stops the checks on their own; Check now still works', async () => {
    const { updater, state } = fakeInstall('homebrew', { checkEnabled: false });
    await updater.check('local');
    await updater.check('auto');
    assert.equal(state.gets.length, 0, 'no request while it is off');
    await updater.check('manual');
    assert.deepEqual(state.gets, [TAP_FORMULA_URL, versionUrl('1.3.0')]);
    assert.equal(updater.view().latest?.version, '1.3.0');
  });

  it('warns when the installed Claude Code is older than the one the new version asks for (and never blocks)', async () => {
    const old = fakeInstall('npm', { claude: '2.1.300' });
    await old.updater.check('manual');
    assert.deepEqual(old.updater.view().latest?.claudeCode, { needs: '2.1.330', installed: '2.1.300', older: true });
    const fresh = fakeInstall('npm', { claude: '2.1.340' });
    await fresh.updater.check('manual');
    assert.equal(fresh.updater.view().latest?.claudeCode?.older, false);
    const none = fakeInstall('npm', { claude: null });
    await none.updater.check('manual');
    assert.equal(none.updater.view().latest?.claudeCode?.older, null);
    assert.equal(old.updater.view().how.canApply, true, 'a warning, not a refusal');
  });

  it('npx and unknown learn the latest version and get a link, but no button', async () => {
    for (const kind of ['npx', 'unknown'] as const) {
      const { updater, state } = fakeInstall(kind);
      await updater.check('manual');
      assert.equal(updater.view().latest?.version, '1.3.0', kind);
      const { how } = updater.view();
      assert.deepEqual([how.canApply, how.command], [false, null], kind);
      assert.match(how.blocked ?? '', /does not update itself/, kind);
      const refused = await updater.apply('1.3.0');
      assert.equal(refused.ok, false, kind);
      assert.equal(state.tabs.length, 0, kind);
    }
  });
});

describe('the security mark of a brew or npm install comes from bulbboard.lastSecurityFix of the manifest', () => {
  const answer = (lastSecurityFix?: unknown) => ({ status: 200, body: manifest({ bulbboard: { claudeCode: '2.1.330', lastSecurityFix } }) });

  for (const kind of ['homebrew', 'npm'] as const) {
    it(`${kind}: the offer is marked security for a fix above the running version, no for one at or below it, unknown for none`, async () => {
      for (const [fix, mark] of [['1.3.0', 'yes'], ['1.2.5', 'yes'], ['1.2.0', 'no'], ['1.1.0', 'no'], [undefined, 'unknown'], ['1.3.1', 'unknown'], ['nonsense', 'unknown']] as const) {
        const { updater, state } = fakeInstall(kind);
        state.reply = answer(fix);
        await updater.check('manual');
        assert.equal(updater.view().latest?.security, mark, `${kind} ${String(fix)}`);
        assert.equal(updater.view().latest?.version, '1.3.0', 'the version offered is the manifest\'s, whatever the field says');
        assert.deepEqual(updater.view().latest?.notes, [], 'still no changelog sections before the update');
      }
    });
  }

  it('is in the state the page is sent (what the HTTP state carries is updater.view()), as the mark and never as the field\'s text', async () => {
    const { updater, state } = fakeInstall('npm');
    state.reply = answer('1.2.5');
    await updater.check('manual');
    const sent = JSON.parse(JSON.stringify(updater.view())) as { latest: Record<string, unknown> };
    assert.equal(sent.latest.security, 'yes');
    assert.equal('lastSecurityFix' in sent.latest, false, 'the page gets the mark, not the manifest field');
    assert.equal(JSON.stringify(sent).includes('1.2.5'), false, 'a version in between is not sent');
  });

  it('survives the cache and a restart: registry answer, cache file, new server, the same mark', async () => {
    const { updater, state, make } = fakeInstall('npm');
    state.reply = answer('1.2.5');
    await updater.check('manual');
    const saved = JSON.parse(readFileSync(state.cacheFile, 'utf8')) as { registry: Record<string, unknown> };
    assert.equal(saved.registry.lastSecurityFix, '1.2.5', 'kept in the cache');
    const restarted = make();
    await restarted.load();
    await restarted.check('local');
    assert.equal(state.gets.length, 1, 'no new request: this is what the cache says');
    assert.equal(restarted.view().latest?.security, 'yes');
  });

  it('reads a cache from before the field as unknown, and a cache edited above latest as unknown', async () => {
    const { updater, state, make } = fakeInstall('npm');
    await updater.check('manual');
    const file = JSON.parse(readFileSync(state.cacheFile, 'utf8')) as { registry: Record<string, unknown> };
    delete file.registry.lastSecurityFix;
    writeFileSync(state.cacheFile, JSON.stringify(file));
    const old = make();
    await old.load();
    await old.check('local');
    assert.equal(old.view().latest?.security, 'unknown');
    file.registry.lastSecurityFix = '9.9.9';
    writeFileSync(state.cacheFile, JSON.stringify(file));
    const edited = make();
    await edited.load();
    await edited.check('local');
    assert.equal(edited.view().latest?.security, 'unknown');
    assert.equal(edited.view().latest?.version, '1.3.0');
  });

  it('never changes the version that can be installed: a hostile field is data', async () => {
    const { updater, state } = fakeInstall('npm');
    state.reply = answer('99.0.0');
    await updater.check('manual');
    assert.equal(updater.view().latest?.version, '1.3.0');
    assert.equal((await updater.apply('99.0.0')).ok, false, 'the field names no version to install');
    assert.equal(state.tabs.length, 0);
    assert.equal((await updater.apply('1.3.0')).ok, true);
    assert.deepEqual(state.tabs, [{ kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'npm', version: '1.3.0', bin: '/usr/bin/npm' }]);
  });
});

describe('what the Update window says for each kind (4.3)', () => {
  it('brew: the command, where it lives, and that brew cannot go back', async () => {
    const { updater, prefix } = fakeInstall('homebrew');
    await updater.check('manual');
    const { how } = updater.view();
    assert.equal(how.kind, 'homebrew');
    assert.equal(how.label, 'Installed by Homebrew');
    assert.equal(how.prefix, prefix);
    assert.equal(how.command, 'brew update && brew upgrade foxpixelhq/tap/bulbboard');
    assert.equal(how.canApply, true);
    assert.equal(how.sudo, null);
    assert.match(how.rollback ?? '', /Homebrew keeps no older versions.*cannot be undone with brew.*npm i -g bulbboard@1\.2\.0/s);
  });

  it('npm: the exact version the check verified, and the way back', async () => {
    const { updater, prefix } = fakeInstall('npm');
    await updater.check('manual');
    const { how } = updater.view();
    assert.equal(how.label, 'Installed by npm');
    assert.equal(how.prefix, prefix);
    assert.equal(how.command, 'npm install -g bulbboard@1.3.0 --no-fund --no-audit');
    assert.equal(how.canApply, true);
    assert.equal(how.rollback, 'npm i -g bulbboard@1.2.0');
  });

  it('npm with a prefix you cannot write to: the button is off, and the sudo command is text', async () => {
    const { updater, state } = fakeInstall('npm', { writable: false });
    await updater.check('manual');
    const { how } = updater.view();
    assert.equal(how.canApply, false);
    assert.equal(how.sudo, 'sudo npm i -g bulbboard@1.3.0');
    assert.match(how.blocked ?? '', /administrator/);
    const refused = await updater.apply('1.3.0');
    assert.equal(refused.ok, false);
    assert.match(refused.message, /sudo npm i -g bulbboard@1\.3\.0/);
    assert.equal(state.tabs.length, 0, 'no tab opens');
    assert.equal(existsSync(state.recordFile), false, 'nothing was recorded');
  });
});

describe('Update on a brew or npm install opens a tab with a command the server fixes', () => {
  it('brew: exactly brew upgrade foxpixelhq/tap/bulbboard, recorded before the tab opens', async () => {
    const { updater, state, prefix } = fakeInstall('homebrew');
    await updater.check('manual');
    const answer = await updater.apply('1.3.0');
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.deepEqual(state.tabs, [{ kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'brew', version: '1.3.0', bin: path.join(prefix, 'bin', 'brew') }]);
    // The record is on disk when the tab opens, not after.
    const record = JSON.parse(state.recordAtOpen ?? 'null') as Record<string, unknown>;
    assert.ok(record, 'last-update.json existed before the tab opened');
    assert.deepEqual({ kind: record.kind, from: record.from, to: record.to, mode: record.mode, undo: record.undo }, { kind: 'homebrew', from: '1.2.0', to: '1.3.0', mode: 'package', undo: null });
    assert.match(String(record.rollback), /cannot be undone with brew/);
    assert.equal((answer as { data?: { terminal?: { id: string } } }).data?.terminal?.id, 'tab-1', 'the page is told which tab to show');
    assert.equal(updater.view().progress?.phase, 'running');
  });

  it('npm: exactly npm install -g bulbboard@X.Y.Z --no-fund --no-audit, with the rollback command in the record', async () => {
    const { updater, state } = fakeInstall('npm');
    await updater.check('manual');
    assert.equal((await updater.apply('1.3.0')).ok, true);
    assert.deepEqual(state.tabs, [{ kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'npm', version: '1.3.0', bin: '/usr/bin/npm' }]);
    const record = JSON.parse(state.recordAtOpen ?? 'null') as Record<string, unknown>;
    assert.deepEqual({ kind: record.kind, undo: record.undo, to: record.to }, { kind: 'npm', undo: 'npm i -g bulbboard@1.2.0', to: '1.3.0' });
  });

  it('the version is the one the check verified: another one, or one that is not X.Y.Z, opens nothing', async () => {
    const { updater, state } = fakeInstall('npm');
    await updater.check('manual');
    for (const version of ['1.4.0', '1.3.0; rm -rf /', '1.3.0-rc.1', '--registry=https://evil.test', '', 7, null, undefined, { toString: () => '1.3.0' }]) {
      const answer = await updater.apply(version);
      assert.equal(answer.ok, false, String(version));
    }
    assert.equal(state.tabs.length, 0);
    assert.equal(existsSync(state.recordFile), false);
  });

  it('npm whose global prefix is not where this copy lives opens nothing: it would install somewhere else', async () => {
    const { updater, state } = fakeInstall('npm', { npmPrefix: '/somewhere/else' });
    await updater.check('manual');
    const answer = await updater.apply('1.3.0');
    assert.equal(answer.ok, false);
    assert.match(answer.message, /\/somewhere\/else/);
    assert.equal(state.tabs.length, 0);
  });

  it('npm whose global prefix is a symlink to the folder this copy lives in is the same prefix: the tab opens', async () => {
    const { updater, state, prefix } = fakeInstall('npm');
    const link = `${prefix}-link`;
    symlinkSync(prefix, link);
    state.npmPrefix = link;
    await updater.check('manual');
    const answer = await updater.apply('1.3.0');
    assert.equal(answer.ok, true, answer.message);
    assert.equal(state.tabs.length, 1);
  });

  it('npm prefix -g that fails opens nothing and leaves no record', async () => {
    const { updater, state } = fakeInstall('npm', { npmPrefixCode: 1 });
    await updater.check('manual');
    const answer = await updater.apply('1.3.0');
    assert.equal(answer.ok, false);
    assert.match(answer.message, /cannot read/);
    assert.equal(state.tabs.length, 0);
    assert.equal(existsSync(state.recordFile), false);
  });

  it('npm prefix -g runs in the folder the update tab runs in, not in whatever folder Bulbboard was started from', async () => {
    const { updater, state } = fakeInstall('npm');
    await updater.check('manual');
    assert.equal((await updater.apply('1.3.0')).ok, true);
    assert.deepEqual(state.prefixCwds, [HOME]);
  });

  it('a tab that cannot open leaves the page where it was (the record is not left saying an update ran)', async () => {
    const { updater, state } = fakeInstall('homebrew');
    await updater.check('manual');
    state.openRefusal = { code: 'limit', error: 'At most 3 terminals can be open. Close one first.' };
    const answer = await updater.apply('1.3.0');
    assert.equal(answer.ok, false);
    assert.match(answer.message, /At most 3 terminals/);
    assert.equal(existsSync(state.recordFile), false);
    state.openRefusal = null;
    assert.equal((await updater.apply('1.3.0')).ok, true, 'the claim was let go: try again');
  });

  it('one update at a time', async () => {
    const { updater, state } = fakeInstall('homebrew');
    await updater.check('manual');
    assert.equal((await updater.apply('1.3.0')).ok, true);
    const again = await updater.apply('1.3.0');
    assert.equal(again.ok, false);
    assert.equal(state.tabs.length, 1);
  });
});

describe('when the update tab ends', () => {
  async function started(kind: 'homebrew' | 'npm', opts = {}) {
    const f = fakeInstall(kind, opts);
    await f.updater.check('manual');
    const answer = (await f.updater.apply('1.3.0')) as { data?: { terminal?: { id: string } } };
    return { ...f, id: answer.data!.terminal!.id };
  }

  it('code 0 and the new version on disk: the tabs are saved, then the login item restarts it', async () => {
    const { updater, state, install, id } = await started('homebrew');
    writeVersion(install.stableRoot!, '1.3.0');
    await updater.updateTabEnded({ id, kind: 'update', exitCode: 0 });
    await updater.settled();
    assert.deepEqual(state.calls.filter((c) => c === 'save tabs' || c.startsWith('detach')), ['save tabs', 'detach launchctl kickstart -k gui/501/com.bulbboard.server']);
    assert.equal(updater.view().progress?.phase, 'restarting');
    assert.equal(updater.view().progress?.to, '1.3.0');
  });

  it('npm replaces the files in place, so the same: save, restart', async () => {
    const { updater, state, install, id } = await started('npm');
    writeVersion(install.stableRoot!, '1.3.0');
    await updater.updateTabEnded({ id, kind: 'update', exitCode: 0 });
    await updater.settled();
    assert.ok(state.calls.includes('detach launchctl kickstart -k gui/501/com.bulbboard.server'));
  });

  it('without the login item the page says how to start it again, with the serve verb', async () => {
    const { updater, install, id } = await started('npm', { loginPid: null });
    writeVersion(install.stableRoot!, '1.3.0');
    await updater.updateTabEnded({ id, kind: 'update', exitCode: 0 });
    await updater.settled();
    const progress = updater.view().progress;
    assert.equal(progress?.phase, 'restart-needed');
    assert.match(progress?.message ?? '', /bulbboard serve/);
  });

  // A failed update says why, in the manager's own line from the tab's output, and what to do; nothing restarts, and
  // Update can be tried again. The output is what brew and npm print, terminal colours included.
  const BREW = 'brew update && brew upgrade foxpixelhq/tap/bulbboard';
  for (const [what, kind, exitCode, output, message] of [
    // 2026-12-02: the page said only that the update did not work, and brew had said this.
    [
      'brew with the old version still on disk: Homebrew does not have it yet',
      'homebrew',
      0,
      // brew's periodic cleanup can print after the warning: the warning is still what is quoted.
      '==> Auto-updated Homebrew!\r\n\x1b[33mWarning:\x1b[0m foxpixelhq/tap/bulbboard 1.2.0 already installed\r\n==> `brew cleanup` has not been run in the last 30 days, running now...\r\n',
      /^Homebrew does not have 1\.3\.0 yet, so Bulbboard stays on 1\.2\.0\. Homebrew said: "Warning: foxpixelhq\/tap\/bulbboard 1\.2\.0 already installed"\. [^]*Check now in a while, and Update again once it offers 1\.3\.0\.$/,
    ],
    [
      'brew with the old version on disk for another reason',
      'homebrew',
      0,
      '==> Upgrading 1 outdated package:\r\nfoxpixelhq/tap/bulbboard 1.2.0 -> 1.3.0\r\n',
      new RegExp(`^Homebrew finished, but the Bulbboard on disk is still 1\\.2\\.0, not 1\\.3\\.0\\. Homebrew said: "foxpixelhq/tap/bulbboard 1\\.2\\.0 -> 1\\.3\\.0"\\. Run ${BREW.replace(/[.&]/g, '\\$&')} in your own terminal`),
    ],
    ['brew with nothing printed', 'homebrew', 0, '', /^Homebrew finished, but the Bulbboard on disk is still 1\.2\.0, not 1\.3\.0\. Run brew update && brew upgrade/],
    [
      'brew update failing',
      'homebrew',
      1,
      '==> Updating Homebrew...\r\nfatal: unable to access \'https://github.com/foxpixelhq/homebrew-tap/\': Could not resolve host: github.com\r\n\x1b[31mError:\x1b[0m Fetching /opt/homebrew/Library/Taps/foxpixelhq/homebrew-tap failed!\r\n',
      /^Homebrew did not finish \(exit code 1\), so Bulbboard stays on 1\.2\.0\. Homebrew said: "Error: Fetching \/opt\/homebrew\/Library\/Taps\/foxpixelhq\/homebrew-tap failed!"\. Fix what it says, or run brew update && brew upgrade foxpixelhq\/tap\/bulbboard in your own terminal/,
    ],
    ['npm failing', 'npm', 243, 'npm error code EACCES\r\nnpm error syscall rename\r\nnpm error path /usr/local/lib/node_modules/bulbboard\r\nnpm error A complete log of this run can be found in: /home/dev/.npm/_logs/2026-12-02T11_59_00_000Z-debug-0.log\r\n',/^npm install did not finish \(exit code 243\), so Bulbboard stays on 1\.2\.0\. npm said: "npm error path \/usr\/local\/lib\/node_modules\/bulbboard"\. /],
    ['npm stopped', 'npm', null, undefined, /^npm install did not finish \(it was stopped\), so Bulbboard stays on 1\.2\.0\. Fix what it says/],
  ] as const) {
    it(`${what}: says why and what to do; nothing restarts, and Update can be tried again`, async () => {
      const { updater, state, id } = await started(kind);
      await updater.updateTabEnded({ id, kind: 'update', exitCode, output });
      await updater.settled();
      assert.ok(!state.calls.some((c) => c.startsWith('detach')), 'nothing restarts');
      const progress = updater.view().progress;
      assert.equal(progress?.phase, 'failed');
      assert.match(progress?.message ?? '', message);
      assert.equal((await updater.apply('1.3.0')).ok, true, 'Update can be tried again');
    });
  }

  it('only the tab it opened counts', async () => {
    const { updater, state, install } = await started('homebrew');
    writeVersion(install.stableRoot!, '1.3.0');
    await updater.updateTabEnded({ id: 'some-other-tab', kind: 'update', exitCode: 0 });
    await updater.updateTabEnded({ id: 'tab-1', kind: 'claude', exitCode: 0 });
    assert.ok(!state.calls.some((c) => c.startsWith('detach')));
    assert.equal(updater.view().progress?.phase, 'running');
  });
});

describe('root is gone after brew removed the old Cellar (3.3)', () => {
  it('restarts by itself: tabs saved, then the login item', async () => {
    const { updater, state } = fakeInstall('homebrew');
    await updater.restartAfterUpgrade();
    await updater.settled();
    assert.deepEqual(state.calls.filter((c) => c === 'save tabs' || c.startsWith('detach')), ['save tabs', 'detach launchctl kickstart -k gui/501/com.bulbboard.server']);
    // The wait it shares with the restart onto a newer build keeps the upgrade's own words.
    assert.match(updater.view().progress?.message ?? '', /^Bulbboard was updated outside this page: the folder it ran from is gone\. Restarting on /);
    assert.deepEqual(updater.view().autoRestart.waiting, [], 'not shown as the restart onto a newer build');
  });

  it('is under way as soon as it is called, so settled() waits for it when nobody waited for the call (onRootGone)', async () => {
    const { updater, state } = fakeInstall('homebrew');
    void updater.restartAfterUpgrade();
    await updater.settled();
    assert.deepEqual(state.calls.filter((c) => c === 'save tabs' || c.startsWith('detach')), ['save tabs', 'detach launchctl kickstart -k gui/501/com.bulbboard.server']);
  });

  it('only once, and not while an update is running', async () => {
    const f = fakeInstall('homebrew');
    await f.updater.check('manual');
    await f.updater.apply('1.3.0');
    await f.updater.restartAfterUpgrade();
    assert.ok(!f.state.calls.some((c) => c.startsWith('detach')), 'the update tab is running: it restarts when that ends');
    const g = fakeInstall('homebrew');
    await g.updater.restartAfterUpgrade();
    await g.updater.settled();
    await g.updater.restartAfterUpgrade();
    await g.updater.settled();
    assert.equal(g.state.calls.filter((c) => c.startsWith('detach')).length, 1);
  });

  it('a command that fails after the folder went still restarts, once the tab has ended', async () => {
    const f = fakeInstall('homebrew');
    await f.updater.check('manual');
    const answer = (await f.updater.apply('1.3.0')) as { data?: { terminal?: { id: string } } };
    await f.updater.restartAfterUpgrade();
    assert.ok(!f.state.calls.some((c) => c.startsWith('detach')), 'not while the tab runs');
    await f.updater.updateTabEnded({ id: answer.data!.terminal!.id, kind: 'update', exitCode: 1 });
    await f.updater.settled();
    assert.equal(f.state.calls.filter((c) => c.startsWith('detach')).length, 1, 'the folder is gone: Bulbboard cannot stay where it is');
  });

  it('waits while a restart would cut something off, says so on the view, and restarts as soon as it is safe', async () => {
    const { updater, state } = fakeInstall('homebrew');
    state.blockers = ['the terminal "claude in app" is still running'];
    await updater.restartAfterUpgrade();
    await updater.settled();
    assert.ok(!state.calls.some((c) => c === 'save tabs' || c.startsWith('detach')), 'nothing is saved or restarted while something would be lost');
    assert.deepEqual(updater.view().restartPending, ['the terminal "claude in app" is still running']);
    assert.deepEqual(updater.view().autoRestart.waiting, [], "the upgrade's wait, not the restart onto a newer build's");
    assert.equal(updater.view().progress, null, 'no restart is under way yet');
    state.blockers = [];
    await updater.restartAfterUpgrade();
    await updater.settled();
    assert.equal(state.calls.filter((c) => c.startsWith('detach')).length, 1);
    assert.equal(updater.view().restartPending, null);
  });

  it('looks again on its own timer and restarts when the blocker goes, once', async () => {
    mock.timers.enable({ apis: ['setInterval'] });
    try {
      const { updater, state } = fakeInstall('homebrew');
      state.blockers = ['a session is starting'];
      await updater.restartAfterUpgrade();
      mock.timers.tick(5000);
      await updater.settled();
      assert.equal(state.calls.filter((c) => c.startsWith('detach')).length, 0, 'still blocked after a look');
      state.blockers = [];
      mock.timers.tick(5000);
      // The look is asynchronous (it reads the disk version first): let it finish.
      for (let i = 0; i < 200 && !state.calls.some((c) => c.startsWith('detach')); i++) await new Promise((resolve) => setImmediate(resolve));
      await updater.settled();
      mock.timers.tick(5000);
      await updater.settled();
      assert.equal(state.calls.filter((c) => c.startsWith('detach')).length, 1);
      assert.equal(updater.view().restartPending, null);
      updater.stop();
    } finally {
      mock.timers.reset();
    }
  });

  it('a failed update command with the folder gone also waits for a safe moment', async () => {
    const f = fakeInstall('homebrew');
    await f.updater.check('manual');
    const answer = (await f.updater.apply('1.3.0')) as { data?: { terminal?: { id: string } } };
    await f.updater.restartAfterUpgrade();
    f.state.blockers = ['the terminal "x" is still running'];
    await f.updater.updateTabEnded({ id: answer.data!.terminal!.id, kind: 'update', exitCode: 1 });
    await f.updater.settled();
    assert.equal(f.state.calls.filter((c) => c.startsWith('detach')).length, 0);
    assert.deepEqual(f.updater.view().restartPending, ['the terminal "x" is still running']);
  });

  it('without the login item it asks for a restart by hand instead', async () => {
    const { updater, state } = fakeInstall('homebrew', { loginPid: null });
    await updater.restartAfterUpgrade();
    await updater.settled();
    assert.ok(!state.calls.some((c) => c.startsWith('detach')));
    assert.equal(updater.view().progress?.phase, 'restart-needed');
  });

  it('refuses a second update while the new files wait for a restart by hand', async () => {
    const { updater, state } = fakeInstall('homebrew', { loginPid: null });
    await updater.check('manual');
    await updater.restartAfterUpgrade();
    await updater.settled();
    assert.equal(updater.view().progress?.phase, 'restart-needed');
    const tabs = state.tabs.length;
    const again = await updater.apply('1.3.0');
    assert.equal(again.ok, false);
    assert.match(again.message, /Restart Bulbboard to run it\.$/);
    assert.equal(state.tabs.length, tabs, 'no second update terminal opens');
  });
});

describe('no request can change the command', () => {
  const caller = { fromPage: true } as never;

  it('updates.apply passes the version on and nothing else: brew still opens exactly brew update && brew upgrade foxpixelhq/tap/bulbboard', async () => {
    const { updater, state, prefix } = fakeInstall('homebrew');
    await updater.check('manual');
    const actions = updateActions({ updater } as unknown as ActionContext);
    assert.equal(actions['updates.apply']!.pageOnly !== undefined, true, 'only the page may');
    const answer = await actions['updates.apply']!.run(
      { version: '1.3.0', command: 'rm -rf /', manager: 'npm', bin: '/bin/sh', args: ['-c', 'x'], file: '/bin/sh', label: 'x', cwd: '/', env: { PATH: '/tmp' } },
      caller,
    );
    assert.equal(answer.status, 200, JSON.stringify(answer.body));
    assert.deepEqual(state.tabs, [{ kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'brew', version: '1.3.0', bin: path.join(prefix, 'bin', 'brew') }]);
    // And the terminal that opens from that spec runs exactly the command, whatever else the spec was dressed with.
    const ptys = fakePtys();
    const terminals = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    terminals.open(state.tabs[0]!);
    assert.deepEqual([ptys.spawned[0]!.file, ptys.spawned[0]!.args], ['/bin/sh', ['-c', '"$0" update && "$0" upgrade foxpixelhq/tap/bulbboard', path.join(prefix, 'bin', 'brew')]]);
  });

  it('terminals.open from a request refuses the update kind, whatever fields come with it', async () => {
    const ptys = fakePtys();
    const terminals = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const actions = terminalActions({ terminals, paths: {}, control: {}, brief: () => '' } as unknown as ActionContext);
    const answer = await actions['terminals.open']!.run({ kind: 'update', manager: 'npm', version: '1.3.0', bin: '/usr/bin/npm', command: 'rm -rf /' }, caller);
    assert.equal(answer.status, 400);
    assert.match((answer.body as { message: string }).message, /only from Update/);
    assert.equal(ptys.spawned.length, 0);
    assert.deepEqual(terminals.list(), []);
  });
});

describe('the link to a release comes from our own package.json', () => {
  it("reads npm's repository forms, and nothing but a GitHub https address", () => {
    assert.equal(releaseBaseOf(JSON.stringify({ repository: { type: 'git', url: 'git+https://github.com/foxpixelhq/bulbboard.git' } })), 'https://github.com/foxpixelhq/bulbboard');
    assert.equal(releaseBaseOf(JSON.stringify({ repository: 'https://github.com/a/b' })), 'https://github.com/a/b');
    for (const bad of [{ url: 'https://evil.test/a/b' }, { url: 'git+ssh://git@github.com/a/b.git' }, { url: 'https://github.com/a/b/../../evil' }, { url: 'javascript:alert(1)' }, 'github:a/b', 7, null]) {
      assert.equal(releaseBaseOf(JSON.stringify({ repository: bad })), null, JSON.stringify(bad));
    }
    assert.equal(releaseBaseOf('not json'), null);
  });
});

describe('what an update brought, shown once', () => {
  const CHANGELOG = `# Changelog

## [Unreleased]

### Added

- Not released yet.

## [1.3.0] - 2026-11-10

### Added

- The thing 1.3.0 adds, with \`code\` and <b>tags</b> as plain text.

### Fixed

- A fix in 1.3.0.

## [1.2.1] - 2026-11-01

### Fixed

- A fix in 1.2.1.

## [1.2.0] - 2026-10-20

### Added

- Already seen in 1.2.0.
`;
  /** An install that runs 1.3.0, after an update from 1.2.0 whose record is on disk. */
  function updated(kind: InstallKind = 'homebrew', record: Record<string, unknown> | null = {}) {
    const f = fakeInstall(kind, { current: '1.3.0' });
    writeFileSync(path.join(f.install.root, 'CHANGELOG.md'), CHANGELOG);
    if (record) writeFileSync(f.state.recordFile, JSON.stringify({ root: f.install.root, from: '1.2.0', to: '1.3.0', kind, fromCommit: null, toCommit: null, mode: 'package', undo: null, at: 1, ...record }));
    return f;
  }

  for (const kind of ['homebrew', 'npm'] as const) {
    it(`${kind}: the sections from the old version to the new one, from the new package's CHANGELOG.md, and the Release link`, async () => {
      const { updater } = updated(kind);
      await updater.loadNotice();
      const notice = updater.view().updated;
      assert.equal(notice?.version, '1.3.0');
      assert.equal(notice?.from, '1.2.0');
      assert.deepEqual(notice?.notes.map((s) => s.version), ['1.3.0', '1.2.1'], 'not Unreleased, not the version it came from');
      assert.equal(notice?.notes[0]?.groups[0]?.items[0], 'The thing 1.3.0 adds, with `code` and <b>tags</b> as plain text.');
      assert.equal(notice?.url, 'https://github.com/foxpixelhq/bulbboard/releases/tag/v1.3.0');
    });
  }

  it('at most a dozen sections', async () => {
    const many = Array.from({ length: 20 }, (_, i) => `## [1.${3 + i}.0] - 2026-11-10\n\n### Added\n\n- Item ${i}.\n`).join('\n');
    const g = fakeInstall('npm', { current: '1.22.0' });
    writeFileSync(path.join(g.install.root, 'CHANGELOG.md'), many);
    writeFileSync(g.state.recordFile, JSON.stringify({ root: g.install.root, from: '1.2.0', to: '1.22.0', kind: 'npm', fromCommit: null, toCommit: null, mode: 'package', undo: null, at: 1 }));
    await g.updater.loadNotice();
    assert.equal(g.updater.view().updated?.notes.length, 12);
    assert.equal(g.updater.view().updated?.notes[0]?.version, '1.22.0');
  });

  it('shown once: after noticeSeen neither this server nor the next one has it, and the record keeps its other fields', async () => {
    const { updater, state, make } = updated();
    await updater.loadNotice();
    assert.equal((await updater.noticeSeen('1.3.0')).ok, true);
    assert.equal(updater.view().updated, null);
    const record = JSON.parse(readFileSync(state.recordFile, 'utf8')) as Record<string, unknown>;
    assert.deepEqual({ from: record.from, to: record.to, mode: record.mode, noticeSeen: record.noticeSeen }, { from: '1.2.0', to: '1.3.0', mode: 'package', noticeSeen: true });
    const next = make();
    await next.loadNotice();
    assert.equal(next.view().updated, null);
  });

  it('another version marks nothing', async () => {
    const { updater, state } = updated();
    await updater.loadNotice();
    await updater.noticeSeen('9.9.9');
    await updater.noticeSeen(undefined);
    assert.notEqual(updater.view().updated, null);
    assert.equal((JSON.parse(readFileSync(state.recordFile, 'utf8')) as Record<string, unknown>).noticeSeen, undefined);
  });

  it('no notice for a clone, a record of another update, no record, or a version that did not go up', async () => {
    const clone = updated('clone');
    await clone.updater.loadNotice();
    assert.equal(clone.updater.view().updated, null, 'a clone has its own notes in the Update dialog');
    for (const record of [{ to: '1.4.0' }, { from: '1.3.0' }, { from: '2.0.0' }, { mode: 'main' }, { from: 'x' }, null]) {
      const f = updated('homebrew', record);
      await f.updater.loadNotice();
      assert.equal(f.updater.view().updated, null, JSON.stringify(record));
    }
  });

  it('an unreadable CHANGELOG.md still gives the version and the link, with no sections', async () => {
    const f = updated();
    writeFileSync(path.join(f.install.root, 'CHANGELOG.md'), '');
    await f.updater.loadNotice();
    assert.deepEqual(f.updater.view().updated?.notes, []);
    assert.equal(f.updater.view().updated?.version, '1.3.0');
  });

  it('updates.noticeSeen is the page\'s, and takes only the version', async () => {
    const { updater, state } = updated();
    await updater.loadNotice();
    const actions = updateActions({ updater } as unknown as ActionContext);
    assert.notEqual(actions['updates.noticeSeen']!.pageOnly, undefined);
    await actions['updates.noticeSeen']!.run({ version: '1.3.0', path: '/etc/passwd' }, { fromPage: true } as never);
    assert.equal(updater.view().updated, null);
    assert.equal(existsSync(state.recordFile), true);
  });
});
