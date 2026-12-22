// Every path setup writes about Bulbboard or node is the
// stable pair of installInfo(), whatever the install kind; setup knows the old and the new form of each entry,
// so a second run changes nothing, and a clone that became a brew install is repointed, not appended to.
// Scratch home only (the suite sets HOME/BULBBOARD_HOME aside); the install kinds are fake file systems.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InstallContext, planInstall, planRemove, setStartAtLogin, wrapperPair } from '../src/install.ts';
import { loginCommand, shellInner } from '../src/platform/loginCommand.ts';
import { shellWords } from '../src/shellQuote.ts';
import { type InstallFs, type InstallInfo, installInfo } from '../src/installKind.ts';
import { scratch } from './helpers.ts';

/** The real checkout: where the skills are read from. What is written is what `info` says, never this. */
const checkout = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const ALL = { login: true, statusLine: true, skill: true, cli: true, guardrails: true };

/** A fake file system, as in test/install-kind.test.ts: `files` exist, `links` is what realpath answers. */
function fakeFs(files: Record<string, string>, links: Record<string, string> = {}): InstallFs {
  const exists = (p: string) => p in files || p in links;
  return { exists, readText: (p) => files[p], realpath: (p) => (p in links ? links[p] : exists(p) ? p : undefined) };
}

const BREW_ROOT = '/opt/homebrew/Cellar/bulbboard/1.2.0/libexec/lib/node_modules/bulbboard';
const BREW_NODE = '/opt/homebrew/Cellar/node/26.13.0_1/bin/node';
/** A Homebrew node: opt leads to the same file as Cellar. */
const BREW_NODE_LINKS = { '/opt/homebrew/opt/node/bin/node': BREW_NODE, [BREW_NODE]: BREW_NODE };
const BREW_FS = fakeFs(
  { [`${BREW_ROOT}/install.json`]: JSON.stringify({ kind: 'homebrew' }) },
  { '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard': BREW_ROOT, ...BREW_NODE_LINKS },
);
const BREW_OPT_ROOT = '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard';
const BREW_OPT_NODE = '/opt/homebrew/opt/node/bin/node';

const NPM_ROOT = '/usr/local/lib/node_modules/bulbboard';
const NPM_FS = fakeFs(
  { [`${NPM_ROOT}/bin/bulbboard.mjs`]: '', '/usr/local/bin/bulbboard': '' },
  { '/usr/local/bin/bulbboard': `${NPM_ROOT}/bin/bulbboard.mjs` },
);

const NPX_ROOT = '/Users/me/.npm/_npx/9f1c2d3e4a5b6c7d/node_modules/bulbboard';

/** A clone on disk with what setup looks at: .git, package.json, both bin files, the skills. */
function cloneOnDisk(): string {
  const dir = scratch(null, 'stable-clone');
  mkdirSync(path.join(dir, '.git'));
  mkdirSync(path.join(dir, 'bin'));
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'bulbboard' }));
  writeFileSync(path.join(dir, 'bin', 'bulbboard.mjs'), '// cli\n');
  writeFileSync(path.join(dir, 'bin', 'statusline.mjs'), '// statusline\n');
  return dir;
}

function context(info: InstallInfo, execPath: string, extra: Partial<InstallContext> = {}) {
  const home = scratch(null, 'stable');
  const ctx: InstallContext = {
    home,
    projectRoot: checkout,
    env: { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), PATH: `/usr/bin:${home}/.local/bin` },
    gitName: null,
    exec: async () => ({ code: 0, stdout: '', stderr: '' }),
    portBusy: async () => false,
    uid: 501,
    node: execPath,
    os: 'darwin',
    info,
    ...extra,
  };
  return { ctx, home };
}

const applyAll = async (steps: Array<{ apply?: () => Promise<void> }>) => {
  for (const step of steps) await step.apply?.();
};
const pending = async (ctx: InstallContext) => (await planInstall(ctx, ALL)).filter((s) => s.apply).map((s) => s.label);

/** The text of every path-bearing thing setup wrote: the two Claude files, runtime.json, the plist, the command. */
function written(home: string): Record<string, string> {
  const plistDir = path.join(home, 'Library', 'LaunchAgents');
  const out: Record<string, string> = {
    'CLAUDE.md': readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8'),
    'settings.json': readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8'),
    'runtime.json': readFileSync(path.join(home, '.config', 'bulbboard', 'runtime.json'), 'utf8'),
  };
  // The command in ~/.local/bin: only a clone has one (Homebrew and npm put bulbboard on PATH themselves).
  if (existsSync(path.join(home, '.local', 'bin', 'bulbboard'))) out.command = readFileSync(path.join(home, '.local', 'bin', 'bulbboard'), 'utf8');
  for (const file of readdirSync(plistDir)) out[file] = readFileSync(path.join(plistDir, file), 'utf8');
  return out;
}

describe('planInstall writes the stable pair for every install kind', () => {
  const kinds: Array<[string, InstallInfo, string, string, string]> = [
    ['homebrew', installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: BREW_FS }), BREW_NODE, BREW_OPT_NODE, BREW_OPT_ROOT],
    ['npm -g', installInfo({ root: NPM_ROOT, execPath: '/usr/local/bin/node', fs: NPM_FS }), '/usr/local/bin/node', '/usr/local/bin/node', NPM_ROOT],
    ['clone', installInfo({ root: '/Users/ada/dev/bulbboard', execPath: BREW_NODE, fs: fakeFs({ '/Users/ada/dev/bulbboard/.git': '' }, BREW_NODE_LINKS) }), BREW_NODE, BREW_OPT_NODE, '/Users/ada/dev/bulbboard'],
  ];

  for (const [kind, info, execPath, node, root] of kinds) {
    it(`${kind}: node, root and script in every place are the stable ones, never /Cellar/; a second run plans no change`, async () => {
      assert.equal(info.node, node);
      assert.equal(info.stableRoot, root);
      const { ctx, home } = context(info, execPath);
      const before = await planInstall(ctx, ALL);
      assert.ok(before.find((s) => s.label === 'Status line')?.apply, 'planning offers everything');
      await applyAll(before);

      const files = written(home);
      const script = `${root}/bin/bulbboard.mjs`;
      for (const [name, text] of Object.entries(files)) assert.ok(!text.includes('/Cellar/'), `${name} names Cellar: ${text}`);
      // The server's PATH: the folder of node first (no claude on this PATH), then the PATH setup ran with.
      const serverPath = `${path.dirname(node)}:/usr/bin:${home}/.local/bin`;
      assert.deepEqual(JSON.parse(files['runtime.json']!), { kind: info.kind, node, root, path: serverPath });
      // A clone has no other command, so setup writes one; Homebrew and npm already put bulbboard on PATH, and a command of
      // Bulbboard's own in ~/.local/bin would come first and hide it (brew warns: "shadowed by commands in ~/.local/bin").
      if (info.kind === 'clone') assert.deepEqual(wrapperPair(files.command!), { node, script }, 'the command runs the stable node and script');
      else assert.equal(files.command, undefined, `${kind}: setup writes no ~/.local/bin/bulbboard`);
      assert.equal(JSON.parse(files['settings.json']!).statusLine.command, `'${node}' '${root}/bin/statusline.mjs'`);
      assert.ok(files['CLAUDE.md']!.includes(`record it once: '${node}' '${script}' guardrail "<what went wrong>"`));
      const plist = files['com.bulbboard.server.plist']!;
      // The program macOS names the login item after: in the data folder, so no upgrade or uninstall of the package takes it.
      assert.ok(plist.includes(`<array>\n    <string>${home}/.config/bulbboard/Bulbboard</string>\n    <string>-lc</string>`), plist);
      assert.ok(plist.includes(`exec '${node}' '${script}' serve`), plist);
      assert.ok(plist.includes(`[ -x '${node}' ] &amp;&amp; [ -f '${script}' ]`), 'checked before it runs');
      assert.ok(plist.includes(`<key>PATH</key>\n    <string>${serverPath}</string>`) && plist.includes(`PATH='${serverPath}'; export PATH; [ -x`), 'the server PATH, for launchd and set in the command');
      assert.deepEqual(await pending(ctx), [], 'a second run changes nothing');
    });
  }

  it('a node version manager is kept as it is and named as pinned in the Runtime step', async () => {
    const nvm = '/Users/ada/.nvm/versions/node/v24.11.0/bin/node';
    const info = installInfo({ root: '/Users/ada/dev/bulbboard', execPath: nvm, fs: fakeFs({ '/Users/ada/dev/bulbboard/.git': '' }) });
    const { ctx } = context(info, nvm);
    const runtime = (await planInstall(ctx, ALL)).find((s) => s.label === 'Runtime')!;
    assert.match(runtime.detail, /pinned to that version/);
    assert.match(runtime.detail, /v24\.11\.0 from nvm/);
    assert.ok(runtime.detail.includes(nvm));
  });
});

describe('planInstall for npx writes no path and says why', () => {
  const info = installInfo({ root: NPX_ROOT, execPath: '/usr/local/bin/node', fs: fakeFs({}) });

  it('refuses Start at login and the status line (and the three other entries that name a path), writing none', async () => {
    assert.equal(info.kind, 'npx');
    const { ctx, home } = context(info, '/usr/local/bin/node');
    const steps = await planInstall(ctx, ALL);
    for (const label of ['Start at login', 'Status line', 'Guardrails', 'Command', 'Runtime']) {
      const step = steps.find((s) => s.label === label)!;
      assert.equal(step.apply, undefined, label);
      assert.match(step.detail, /runs from npx/, label);
      assert.match(step.detail, /npm i -g bulbboard/, label);
    }
    await applyAll(steps);
    assert.equal(existsSync(path.join(home, 'Library', 'LaunchAgents')), false, 'no plist');
    assert.equal(existsSync(path.join(home, '.config', 'bulbboard', 'runtime.json')), false);
    assert.equal(existsSync(path.join(home, '.local', 'bin')), false);
    assert.equal(existsSync(path.join(home, '.claude', 'settings.json')), false, 'no statusLine');
    assert.doesNotMatch(existsSync(path.join(home, '.claude', 'CLAUDE.md')) ? readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8') : '', /guardrail "<what went wrong>"/);
  });

  it('the switch in the settings dialog refuses to turn it on, with the same reason, and writes nothing', async () => {
    const { ctx, home } = context(info, '/usr/local/bin/node');
    const answer = await setStartAtLogin({ ...ctx }, true);
    assert.equal(answer.ok, false);
    assert.match(answer.message, /runs from npx/);
    assert.equal(existsSync(path.join(home, 'Library', 'LaunchAgents')), false);
  });
});

describe('a clone that became a brew install is repointed, not appended to', () => {
  async function fromClone() {
    const root = cloneOnDisk();
    const cloneInfo = installInfo({ root, execPath: BREW_NODE, fs: fakeFs({ [`${root}/.git`]: '' }, BREW_NODE_LINKS) });
    assert.equal(cloneInfo.kind, 'clone');
    const { ctx, home } = context(cloneInfo, BREW_NODE, { projectRoot: root });
    // The user's own lines around ours, which must survive.
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# Mine\n- my own rule\n');
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ model: 'opus' }));
    await applyAll(await planInstall(ctx, ALL));
    const brew = { ...ctx, projectRoot: BREW_ROOT, info: installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: BREW_FS }) };
    return { ctx: brew, home, root };
  }

  it('plans a repoint for each entry (statusLine, guardrail line, runtime, login item), none as a new one, and takes the clone’s command away, which would hide the installed one', async () => {
    const { ctx, home, root } = await fromClone();
    const steps = await planInstall(ctx, ALL);
    const by = (label: string) => steps.find((s) => s.label === label)!;
    assert.match(by('Status line').detail, /^Repoint /);
    assert.match(by('Guardrails').detail, /^Repoint /);
    assert.match(by('Command').detail, /Bulbboard's own copy of the command.*Homebrew already puts bulbboard on your PATH.*hides the installed version/);
    assert.equal(by('Command').fix, 'Remove the old command');
    assert.ok(by('Command').apply, 'the clone still exists, and its command is still ours: it goes');
    assert.ok(by('Runtime').apply);
    assert.ok(by('Start at login').apply);
    assert.ok(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8').includes(root));

    await applyAll(steps);
    const files = written(home);
    const memory = files['CLAUDE.md']!;
    assert.equal(memory.split('\n').filter((l) => l.includes('guardrail "<what went wrong>"')).length, 1, 'one guardrail line, not two');
    assert.ok(memory.includes(`'${BREW_OPT_NODE}' '${BREW_OPT_ROOT}/bin/bulbboard.mjs' guardrail`));
    assert.ok(memory.startsWith('# Mine\n- my own rule\n'), 'the user’s lines stay');
    assert.equal(JSON.parse(files['settings.json']!).statusLine.command, `'${BREW_OPT_NODE}' '${BREW_OPT_ROOT}/bin/statusline.mjs'`);
    assert.equal(JSON.parse(files['settings.json']!).model, 'opus');
    assert.equal(files.command, undefined, 'no ~/.local/bin/bulbboard is left beside the installed one');
    assert.deepEqual(JSON.parse(files['runtime.json']!), { kind: 'homebrew', node: BREW_OPT_NODE, root: BREW_OPT_ROOT, path: `${path.dirname(BREW_OPT_NODE)}:/usr/bin:${home}/.local/bin` });
    for (const [name, text] of Object.entries(files)) assert.ok(!text.includes(root) && !text.includes('/Cellar/'), `${name} still names the clone or Cellar`);
    assert.deepEqual(await pending(ctx), [], 'and a second run changes nothing');
  });

  it('a command link to another folder that is not a Bulbboard package is left alone', async () => {
    const { ctx, home } = await fromClone();
    const other = scratch(null, 'not-ours');
    mkdirSync(path.join(other, 'bin'));
    writeFileSync(path.join(other, 'bin', 'bulbboard.mjs'), '// somebody else’s\n');
    const link = path.join(home, '.local', 'bin', 'bulbboard');
    rmSync(link);
    symlinkSync(path.join(other, 'bin', 'bulbboard.mjs'), link);
    const step = (await planInstall(ctx, ALL)).find((s) => s.label === 'Command')!;
    assert.equal(step.apply, undefined);
    assert.match(step.detail, /not Bulbboard's/);
  });
});

describe('the login command, run through a real shell with hostile paths', () => {
  // A root and a node whose names hold ', $(…) and backticks: the command must treat them as plain text.
  // X and Y are relative, so they would appear in the shell's working folder if anything were executed.
  const hostile = "ada's $(touch X) `touch Y` & ;";

  function fixture() {
    const cwd = scratch(null, 'hostile-cwd');
    const parent = scratch(null, 'hostile');
    const root = path.join(parent, hostile, 'root');
    const nodeDir = path.join(parent, hostile, 'nodebin');
    mkdirSync(path.join(root, 'bin'), { recursive: true });
    mkdirSync(nodeDir, { recursive: true });
    const node = path.join(nodeDir, 'node');
    writeFileSync(node, '#!/bin/sh\nfor a in "$@"; do printf "arg=%s\\n" "$a"; done\n', { mode: 0o755 });
    const script = path.join(root, 'bin', 'bulbboard.mjs');
    writeFileSync(script, '// cli\n');
    return { cwd, root, node, script };
  }
  const run = (cwd: string, root: string, node: string) =>
    spawnSync('/bin/sh', ['-c', loginCommand({ projectRoot: root, node })], { cwd, encoding: 'utf8' });

  it('runs the stub node with the literal script path and serve, executing nothing from the names', () => {
    const f = fixture();
    const out = run(f.cwd, f.root, f.node);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, `arg=${f.script}\narg=serve\n`, 'the literal path reaches exec');
    assert.deepEqual(readdirSync(f.cwd), [], 'X and Y were not made: nothing in the names ran');
  });

  it('with the script gone says so (literal path in the message), exits 0 and runs nothing', () => {
    const f = fixture();
    rmSync(f.script);
    const out = run(f.cwd, f.root, f.node);
    assert.equal(out.status, 0, out.stderr);
    assert.equal(out.stdout, '', 'nothing was exec’d');
    assert.ok(out.stderr.includes(f.script), out.stderr);
    assert.deepEqual(readdirSync(f.cwd), []);
  });

  it('with node gone says so, exits 0 and runs nothing', () => {
    const f = fixture();
    rmSync(f.node);
    const out = run(f.cwd, f.root, f.node);
    assert.equal(out.status, 0, out.stderr);
    assert.ok(out.stderr.includes(f.node), out.stderr);
    assert.deepEqual(readdirSync(f.cwd), []);
  });
});

describe('shellWords: what setup reads back of a command it wrote', () => {
  const quoted = (...words: string[]) => words.map((w) => `'${shellInner(w)}'`).join(' ');

  it('round-trips what shellInner writes, whatever the words hold', () => {
    for (const words of [
      ['/usr/local/bin/node'],
      ['/usr/local/bin/node', '/opt/x/bin/statusline.mjs'],
      ["/a/ada's clone/bin/x.mjs"],
      ["'", "''", "'a'b'"],
      ['/with space/and $HOME `x` $(y) ; | & "dq" \\bs', '*?[]{}'],
      ['/x', 'é ✓'],
    ]) {
      assert.deepEqual(shellWords(quoted(...words)), words, quoted(...words));
    }
  });

  it('answers null for anything that is not single-quoted words with one space between', () => {
    for (const text of [
      '', // nothing
      "'unterminated", // no closing quote
      "'a' 'unterminated",
      "'a'  'b'", // double space
      "'a' ", // trailing space
      " 'a'", // leading space
      "'a''b'", // two quotes in a row are not a space (and not shellInner's '\'' either)
      "'a' b", // an unquoted word
      "'a'; rm -rf ~", // shell syntax after a word
      "'a' $(x)",
      'bare', // no quotes at all
      '"double"', // double quotes are not ours
      "'a'\\'", // an escape that does not reopen the quote
    ]) {
      assert.equal(shellWords(text), null, JSON.stringify(text));
    }
  });

  it("'' is one empty word, not null (an empty path is still a word; the callers then fail it on isAbsolute)", () => {
    assert.deepEqual(shellWords("''"), ['']);
  });
});

describe('an old-form bare-path status line is ours whatever characters the path has (the old code never shell-parsed it)', () => {
  for (const name of ['my clone', 'clone (new)', "ada's $HOME `x`"]) {
    it(`"${name}": recognised and repointed, and --remove takes it away`, async () => {
      const parent = scratch(null, 'oldpath');
      const root = path.join(parent, name);
      mkdirSync(path.join(root, 'bin'), { recursive: true });
      writeFileSync(path.join(root, 'bin', 'bulbboard.mjs'), '// cli\n');
      writeFileSync(path.join(root, 'bin', 'statusline.mjs'), '// statusline\n');
      const node = '/usr/local/bin/node';
      const info = installInfo({ root: '/Users/ada/dev/bulbboard', execPath: node, fs: fakeFs({ '/Users/ada/dev/bulbboard/.git': '' }) });
      const { ctx, home } = context(info, node);
      mkdirSync(path.join(home, '.claude'), { recursive: true });
      const file = path.join(home, '.claude', 'settings.json');
      writeFileSync(file, JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: path.join(root, 'bin', 'statusline.mjs') } }));

      const step = (await planInstall(ctx, { ...ALL, login: false })).find((s) => s.label === 'Status line')!;
      assert.ok(step.apply, step.detail);
      assert.match(step.detail, /^Repoint /);
      await step.apply();
      assert.equal(JSON.parse(readFileSync(file, 'utf8')).statusLine.command, `'${node}' '/Users/ada/dev/bulbboard/bin/statusline.mjs'`);

      // --remove recognises the old form too (rewritten back to it, as an install of the old setup left it).
      writeFileSync(file, JSON.stringify({ model: 'opus', statusLine: { type: 'command', command: path.join(root, 'bin', 'statusline.mjs') } }));
      await applyAll((await planRemove(ctx)).filter((s) => s.label === 'Status line'));
      assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { model: 'opus' });
    });
  }
});

describe('setup knows the older form of each entry and writes the new one once', () => {
  it('a bare statusLine path, a guardrail line without node and a runtime.json without kind are rewritten, then left alone', async () => {
    const root = cloneOnDisk();
    const node = '/usr/local/bin/node';
    const info = installInfo({ root, execPath: node, fs: fakeFs({ [`${root}/.git`]: '' }) });
    const { ctx, home } = context(info, node, { projectRoot: root });
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    mkdirSync(path.join(home, '.config', 'bulbboard'), { recursive: true });
    const guardrails = path.join(home, '.config', 'bulbboard', 'guardrails.md');
    writeFileSync(
      path.join(home, '.claude', 'CLAUDE.md'),
      `- When the user corrects a mistake you could make again, record it once: '${root}/bin/bulbboard.mjs' guardrail "<what went wrong>" --rule "<what to do instead>" (add --repo <repo> when it only applies there).\n@${guardrails}\n`,
    );
    writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: `${root}/bin/statusline.mjs`, padding: 1 } }));
    writeFileSync(path.join(home, '.config', 'bulbboard', 'runtime.json'), JSON.stringify({ node, root }));

    const steps = await planInstall(ctx, ALL);
    for (const label of ['Status line', 'Guardrails', 'Runtime']) assert.ok(steps.find((s) => s.label === label)!.apply, label);
    await applyAll(steps);
    const memory = readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
    assert.equal(memory.split('\n').filter((l) => l.includes('guardrail "<what went wrong>"')).length, 1);
    assert.ok(memory.includes(`record it once: '${node}' '${root}/bin/bulbboard.mjs' guardrail`));
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).statusLine, {
      type: 'command',
      command: `'${node}' '${root}/bin/statusline.mjs'`,
      padding: 1,
      refreshInterval: 30,
    });
    assert.deepEqual(JSON.parse(readFileSync(path.join(home, '.config', 'bulbboard', 'runtime.json'), 'utf8')), { kind: 'clone', node, root, path: `/usr/local/bin:/usr/bin:${home}/.local/bin` });
    assert.deepEqual(await pending(ctx), []);
  });

  it('a status line of the new form from an install that is gone is ours; one with other shell syntax, or another interpreter, is not', async () => {
    const root = cloneOnDisk();
    const node = '/usr/local/bin/node';
    const info = installInfo({ root, execPath: node, fs: fakeFs({ [`${root}/.git`]: '' }) });
    const { ctx, home } = context(info, node, { projectRoot: root });
    mkdirSync(path.join(home, '.claude'), { recursive: true });
    const file = path.join(home, '.claude', 'settings.json');
    const statusStep = async (command: string) => {
      writeFileSync(file, JSON.stringify({ statusLine: { type: 'command', command } }));
      return (await planInstall(ctx, { ...ALL, login: false })).find((s) => s.label === 'Status line')!;
    };
    const gone = "'/opt/homebrew/opt/node/bin/node' '/opt/homebrew/Cellar/bulbboard/0.9.0/libexec/lib/node_modules/bulbboard/bin/statusline.mjs'";
    assert.ok((await statusStep(gone)).apply, 'ours: its install is gone');
    for (const mine of [
      `'/bin/sh' '${root}/bin/statusline.mjs'`, // not a node
      `'${node}' '${root}/bin/statusline.mjs'; rm -rf ~`, // more than the pair
      `'${node}' '${root}/bin/statusline.mjs' --other`,
    ]) {
      const step = await statusStep(mine);
      assert.equal(step.apply, undefined, mine);
      assert.match(step.detail, /your own status line/, mine);
    }
  });

  it('a path with a single quote in it survives the round trip through the guardrail line and the statusLine', async () => {
    const parent = scratch(null, 'quote');
    const root = path.join(parent, "ada's clone");
    mkdirSync(path.join(root, '.git'), { recursive: true });
    mkdirSync(path.join(root, 'bin'));
    writeFileSync(path.join(root, 'bin', 'bulbboard.mjs'), '// cli\n');
    writeFileSync(path.join(root, 'bin', 'statusline.mjs'), '// statusline\n');
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'bulbboard' }));
    const node = '/usr/local/bin/node';
    const info = installInfo({ root, execPath: node, fs: fakeFs({ [`${root}/.git`]: '' }) });
    const { ctx, home } = context(info, node, { projectRoot: root });
    await applyAll(await planInstall(ctx, ALL));
    assert.deepEqual(await pending(ctx), [], 'nothing to do after writing');
    // A different node: both entries must be recognised as ours (parsed back through the quote) and repointed.
    const other = '/opt/other/bin/node';
    const moved = { ...ctx, node: other, info: installInfo({ root, execPath: other, fs: fakeFs({ [`${root}/.git`]: '' }) }) };
    assert.deepEqual((await pending(moved)).filter((l) => l === 'Status line' || l === 'Guardrails'), ['Guardrails', 'Status line']);
    await applyAll(await planInstall(moved, ALL));
    const memory = readFileSync(path.join(home, '.claude', 'CLAUDE.md'), 'utf8');
    assert.equal(memory.split('\n').filter((l) => l.includes('guardrail "<what went wrong>"')).length, 1, 'repointed, not appended');
    assert.ok(memory.includes(`'${other}' '${root.replaceAll("'", "'\\''")}/bin/bulbboard.mjs' guardrail`), memory);
    assert.equal(JSON.parse(readFileSync(path.join(home, '.claude', 'settings.json'), 'utf8')).statusLine.command, `'${other}' '${root.replaceAll("'", "'\\''")}/bin/statusline.mjs'`);
    assert.deepEqual(await pending(moved), []);
  });
});
