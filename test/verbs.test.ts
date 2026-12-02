// `bulbboard --version`, `selftest` and `setup` as verbs of bin/bulbboard.mjs (src/version.ts, src/selftest.ts,
// src/setupCli.ts): none of them needs a server or a token.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { MIN_CLAUDE_VERSION } from '../src/claudeVersion.ts';
import { scratch, NODE_MODULES } from './helpers.ts';

const REPO = path.join(import.meta.dirname, '..');
const BIN = path.join(REPO, 'bin', 'bulbboard.mjs');

/** A folder laid out like an install: the real bin and package.json, src/ linked, and public/. */
function install(): string {
  const dir = realpathSync(scratch(null, 'verbs'));
  mkdirSync(path.join(dir, 'bin'));
  copyFileSync(BIN, path.join(dir, 'bin', 'bulbboard.mjs'));
  copyFileSync(path.join(REPO, 'package.json'), path.join(dir, 'package.json'));
  symlinkSync(path.join(REPO, 'src'), path.join(dir, 'src'));
  symlinkSync(NODE_MODULES, path.join(dir, 'node_modules'));
  cpSync(path.join(REPO, 'public'), path.join(dir, 'public'), { recursive: true });
  return dir;
}

/** A PATH with a `claude` that answers --version with `answer`, in front of the real one. */
function fakeClaude(answer: string): string {
  const bin = scratch(null, 'claude-bin');
  const file = path.join(bin, 'claude');
  writeFileSync(file, `#!/bin/sh\necho '${answer}'\n`);
  chmodSync(file, 0o755);
  return `${bin}:${process.env.PATH}`;
}

function run(root: string, args: string[], env: Record<string, string> = {}, cwd = root) {
  const home = scratch(null, 'verbs-home');
  return spawnSync(process.execPath, [path.join(root, 'bin', 'bulbboard.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 60_000,
    env: { PATH: process.env.PATH ?? '', HOME: home, BULBBOARD_HOME: path.join(home, 'bb'), ...env },
  });
}

describe('bulbboard --version', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')) as { version: string };

  it('says the version, how it is installed, the Node and the Claude Code in use (and answers to -v and version)', () => {
    const root = install();
    mkdirSync(path.join(root, '.git'));
    for (const word of ['--version', '-v', 'version']) {
      const r = run(root, [word], { PATH: fakeClaude('2.1.399 (Claude Code)') });
      assert.equal(r.status, 0, r.stderr);
      const [first, second] = r.stdout.trim().split('\n');
      assert.equal(first, `bulbboard ${pkg.version} (clone, ${root})`);
      assert.equal(second, `Node v${process.versions.node}, Claude Code 2.1.399 (minimum ${MIN_CLAUDE_VERSION})`);
    }
  });

  it('names Homebrew when the formula\'s install.json is there, and says when Claude Code is older than the minimum', () => {
    const root = install();
    writeFileSync(path.join(root, 'install.json'), '{"kind":"homebrew"}');
    const r = run(root, ['--version'], { PATH: fakeClaude('2.0.1 (Claude Code)') });
    assert.match(r.stdout, /^bulbboard \S+ \(Homebrew, /);
    assert.ok(r.stdout.includes(`Claude Code 2.0.1 (minimum ${MIN_CLAUDE_VERSION}, older)`), r.stdout);
  });

  it('--json gives the same for scripts', () => {
    const root = install();
    const r = run(root, ['--version', '--json'], { PATH: fakeClaude('2.1.399 (Claude Code)') });
    assert.deepEqual(JSON.parse(r.stdout), {
      version: pkg.version,
      kind: 'unknown',
      root,
      node: process.versions.node,
      claude: { version: '2.1.399', minimum: MIN_CLAUDE_VERSION, ok: true },
    });
  });

  it('works without claude on the PATH, and without a token or a server', () => {
    const r = run(install(), ['--version', '--json'], { PATH: path.dirname(process.execPath) });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).claude.version, null);
  });
});

describe('bulbboard selftest', () => {
  it('passes in a scratch install with exit 0', () => {
    const r = run(install(), ['selftest']);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ok {2}public\/index\.html/);
    assert.match(r.stdout, /ok {2}node-pty runs a terminal/);
    assert.match(r.stdout, /selftest passed/);
  });

  it('does not depend on the folder it is run from (brew test runs it in an empty one)', () => {
    const root = install();
    const r = run(root, ['selftest'], {}, realpathSync(scratch(null, 'verbs-cwd')));
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ok {2}@xterm\/xterm/);
  });

  it('with public/index.html removed exits 1 and names what is missing', () => {
    const root = install();
    rmSync(path.join(root, 'public', 'index.html'));
    const r = run(root, ['selftest']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /FAIL public\/index\.html is missing/);
    assert.match(r.stderr, /selftest failed: 1 problem/);
  });

  it('names every missing thing, not only the first', () => {
    const root = install();
    rmSync(path.join(root, 'public'), { recursive: true });
    const r = run(root, ['selftest']);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /public\/index\.html is missing/);
  });

  it('looks for claude on the PATH setup recorded, as the login item will: found, not found with the fix, or not checked before setup', () => {
    const root = install();
    const claudeDir = fakeClaude('2.1.399 (Claude Code)').split(':')[0]!;
    const cases: Array<[string, string | null, number, RegExp]> = [
      ['found', `${claudeDir}:/usr/bin:/bin`, 0, new RegExp(`^ok {2}claude for the server: ${claudeDir}/claude$`, 'm')],
      ['not found', '/usr/bin:/bin', 1, /^FAIL claude is not on the PATH of Bulbboard's server \(\/usr\/bin:\/bin\).*run bulbboard setup there/m],
      ['before setup', null, 0, /^ok {2}claude for the server: not checked, setup has not recorded its PATH here yet$/m],
    ];
    for (const [what, recorded, status, said] of cases) {
      const home = scratch(null, 'selftest-home');
      mkdirSync(path.join(home, 'bb'));
      if (recorded !== null) writeFileSync(path.join(home, 'bb', 'runtime.json'), JSON.stringify({ kind: 'clone', node: process.execPath, root, path: recorded }));
      const r = run(root, ['selftest'], { HOME: home, BULBBOARD_HOME: path.join(home, 'bb') });
      assert.equal(r.status, status, `${what}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout + r.stderr, said, what);
    }
  });
});

describe('bulbboard setup', () => {
  it('--dry-run through bin shows the same steps as scripts/setup.ts (npm run setup before it was a verb)', () => {
    const env = { PATH: fakeClaude('2.1.399 (Claude Code)') };
    const home = scratch(null, 'setup-home');
    const through = (args: string[]) => spawnSync(process.execPath, args, { cwd: REPO, encoding: 'utf8', timeout: 60_000, env: { ...env, HOME: home, BULBBOARD_HOME: path.join(home, 'bb') } });
    const verb = through([BIN, 'setup', '--dry-run']);
    const old = through([path.join(REPO, 'scripts', 'setup.ts'), '--dry-run']);
    assert.equal(verb.status, 0, verb.stderr);
    assert.match(verb.stdout, /Dry run: \d+ change\(s\) above were not made\./);
    assert.match(verb.stdout, /^[•✓] /m);
    assert.equal(verb.stdout, old.stdout);
  });

  it('an unknown option, and a setup no terminal can answer, are refused with exit 2 and nothing written; --help and -h answer 0, for app and open too', () => {
    const root = install();
    const cases: Array<[string[], number, RegExp]> = [
      [['setup', '--bogus'], 2, /Unknown option --bogus\.[^]*Usage: bulbboard setup/],
      [['setup'], 2, /^bulbboard setup alone opens the setup guide for a person at a terminal, and there is none here, so nothing was changed\. Rerun it with --yes/],
      [['setup', '--remove'], 2, /there is none here, so nothing was changed/],
      [['setup', '--help'], 0, /^Usage: bulbboard setup\n[^]*--yes {13}make every change at once, for scripts/],
      [['setup', '-h'], 0, /^Usage: bulbboard setup/],
      [['app', '--help'], 0, /^Usage: bulbboard app \[--remove\]/],
      [['app', '-h'], 0, /^Usage: bulbboard app /],
      // Without a terminal and with no command, the usage, as before: a script or a session's tool never opens the app.
      [[], 2, /^Usage: bulbboard \[<command>\]/],
      [['open', '--bogus'], 2, /^Unknown option --bogus\.[^]*Usage: bulbboard \[open\]/],
      [['open', '--help'], 0, /^Usage: bulbboard \[open\]/],
    ];
    for (const [args, status, said] of cases) {
      const home = scratch(null, 'verbs-home');
      // stdin closed, as in a script or a session's Bash tool: no terminal to confirm anything.
      const r = spawnSync(process.execPath, [path.join(root, 'bin', 'bulbboard.mjs'), ...args], {
        cwd: root, encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: fakeClaude('2.1.399 (Claude Code)'), HOME: home, BULBBOARD_HOME: path.join(home, 'bb') },
      });
      assert.equal(r.status, status, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
      assert.match(r.stdout + r.stderr, said, args.join(' '));
      assert.deepEqual(readdirSync(home), [], `${args.join(' ')} wrote nothing`);
    }
  });

  it('stops with the fix, and with nothing written, when claude is not found on the PATH it would record for the server', () => {
    // claude found only through a relative PATH entry: setup's terminal runs it, the login item never could.
    const cwd = realpathSync(scratch(null, 'relative-path'));
    mkdirSync(path.join(cwd, 'bin'));
    writeFileSync(path.join(cwd, 'bin', 'claude'), "#!/bin/sh\necho '2.1.399 (Claude Code)'\n", { mode: 0o755 });
    const home = scratch(null, 'setup-home');
    // Every step that writes into the home (status line, skills, command, guardrails, runtime.json); no login item or app.
    for (const extra of [[], ['--dry-run']]) {
      const r = spawnSync(process.execPath, [BIN, 'setup', '--yes', '--no-login', '--no-app', ...extra], {
        cwd, encoding: 'utf8', timeout: 60_000,
        env: { PATH: `bin:${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: path.join(home, 'bb') },
      });
      const label = `setup ${extra.join(' ')}`;
      assert.equal(r.status, 1, `${label}: ${r.stdout}${r.stderr}`);
      assert.match(r.stderr, /Setup stopped, nothing was changed: claude is not on the PATH of Bulbboard's server \([^)]*\)[^]*run bulbboard setup there/, label);
      assert.doesNotMatch(r.stdout, /done:|Done\.|bulbboard open/, `${label}: no step ran`);
      assert.deepEqual(readdirSync(home), [], `${label}: nothing half done in the home`);
    }
  });
});
