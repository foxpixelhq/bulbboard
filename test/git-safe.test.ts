// The git config keys that run a program are switched off for the server's git commands (src/gitSafe.ts): a repo
// a worker can write plants each kind, and the server's own reads (a repo scan, a worktree's status) start none.
// Real git, in a scratch repo; the plants only write a marker file.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { GIT_NO_PROGRAMS_ENV, safeGitEnv } from '../src/gitSafe.ts';
import { type Runner, run } from '../src/run.ts';
import { readRepo } from '../src/sources/repos.ts';
import { Updater } from '../src/updates.ts';
import { WorktreeStatus } from '../src/whereStopped.ts';
import { result, scratch } from './helpers.ts';

/** A repo with a planted fsmonitor, filter driver, diff driver and hooks, each of which leaves a marker when run. */
function planted(dir: string): { repo: string; ran: () => string[] } {
  const repo = path.join(dir, 'repo');
  const marks = path.join(dir, 'marks');
  mkdirSync(repo, { recursive: true });
  mkdirSync(marks);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', env: { ...process.env, ...GIT_NO_PROGRAMS_ENV } });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'ada@example.invalid');
  git('config', 'user.name', 'Ada');
  writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  writeFileSync(path.join(repo, '.gitattributes'), '*.txt filter=planted diff=planted\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'one');
  const script = (name: string) => {
    const file = path.join(dir, `${name}.sh`);
    writeFileSync(file, `#!/bin/sh\ntouch '${path.join(marks, name)}'\ncat\n`);
    chmodSync(file, 0o755);
    return file;
  };
  git('config', 'core.fsmonitor', script('fsmonitor'));
  git('config', 'filter.planted.clean', script('clean'));
  git('config', 'filter.planted.smudge', script('smudge'));
  git('config', 'diff.planted.textconv', script('textconv'));
  git('config', 'core.hooksPath', path.join(dir, 'hooks'));
  mkdirSync(path.join(dir, 'hooks'));
  for (const hook of ['post-index-change', 'reference-transaction']) writeFileSync(path.join(dir, 'hooks', hook), `#!/bin/sh\ntouch '${path.join(marks, hook)}'\n`), chmodSync(path.join(dir, 'hooks', hook), 0o755);
  // A change git must read through the filter to compare.
  writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  return { repo, ran: () => readdirSync(marks).sort() };
}

describe('git commands of the server run no program a repo names', () => {
  it('starts none of the planted programs on a repo scan or a worktree status, and the plants do run without it', async (t) => {
    const { repo, ran } = planted(scratch(t, 'git-safe'));
    // Without the switch, a plain status starts them: the plants work.
    execFileSync('git', ['-C', repo, 'status', '--porcelain'], { stdio: 'pipe' });
    assert.ok(ran().includes('fsmonitor') && ran().includes('clean'), `the plants run without it: ${ran().join(', ')}`);
    const before = ran().length;
    for (const mark of ran()) rmSync(path.join(path.dirname(repo), 'marks', mark));
    assert.equal(ran().length, 0, `cleared ${before}`);

    const scanned = await readRepo({ path: repo, root: path.dirname(repo), name: 'repo' }, run, 20_000);
    assert.equal(scanned.gitError, null);
    assert.ok(scanned.git, 'the scan read the status');
    assert.equal(await new WorktreeStatus(run, { timeoutMs: 20_000 }).read(repo), 1, 'the change is still seen');
    const env = await safeGitEnv(run, repo, 20_000);
    // A patch as the server makes one (src/reviewExport.ts): its flags keep the diff drivers from running.
    execFileSync('git', ['-C', repo, 'diff', '--no-ext-diff', '--no-textconv', 'HEAD'], { stdio: 'pipe', env: { ...process.env, ...env } });
    assert.deepEqual(ran(), [], 'no planted program ran');
    assert.ok(existsSync(repo));
  });

  it('switches off every key that runs a program, and each driver the repo names by its name', async (t) => {
    const { repo } = planted(scratch(t, 'git-safe-keys'));
    const env = await safeGitEnv(run, repo, 20_000);
    const pairs = Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => `${env[`GIT_CONFIG_KEY_${i}`]}=${env[`GIT_CONFIG_VALUE_${i}`]}`);
    for (const pair of ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'core.sshCommand=ssh', 'credential.helper=', 'filter.planted.clean=', 'filter.planted.smudge=', 'filter.planted.required=false']) {
      assert.ok(pairs.includes(pair), `${pair} in ${pairs.join(' ')}`);
    }
    // Without a readable config, the fixed keys alone.
    const none = await safeGitEnv(run, path.join(repo, 'nowhere'), 20_000);
    assert.deepEqual(none, GIT_NO_PROGRAMS_ENV);
  });
});

describe('the credential helpers a fetch keeps (safeGitEnv with credentials)', () => {
  /**
   * A git that lists helpers only through `config -z --show-scope --get-regexp` (Apple Git: its osxkeychain sits in a file
   * neither --system nor --global reads), each entry as `scope NUL key NL value NUL`; anything else is not found. It records
   * where it was asked, to show the read is made outside any repo.
   */
  type Entry = [scope: string, value: string, key?: string];
  const asked: Array<string | undefined> = [];
  const gitWith =
    (entries: Entry[]): Runner =>
    async (_command, args, options) => {
      if (args.join(' ') !== 'config -z --show-scope --get-regexp ^credential\\..*helper$') return result({ code: 1 });
      asked.push(options.cwd);
      return result({ code: 0, stdout: entries.map(([scope, value, key = 'credential.helper']) => `${scope}\0${key}\n${value}\0`).join('') });
    };
  const pairsOf = (env: Record<string, string>) => Array.from({ length: Number(env.GIT_CONFIG_COUNT) }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`]!, env[`GIT_CONFIG_VALUE_${i}`]!] as const);
  const isHelperKey = (key: string) => /^credential\.(?:.+\.)?helper$/.test(key);
  /** The helpers git would run for one URL: the list built in order, an empty value resetting it (git-config(1)). */
  const effective = (env: Record<string, string>) => {
    let list: string[] = [];
    for (const [key, value] of pairsOf(env)) if (isHelperKey(key)) list = value === '' ? [] : [...list, `${key}=${value}`];
    return list;
  };

  it('keeps the helpers of the system, global and built-in scopes (the plain key and a URL one), drops the repo own, the worktree and the command line, and reads outside any repo', async () => {
    const url = 'credential.https://github.com.helper';
    const table: Array<{ name: string; entries: Entry[]; effective: string[] }> = [
      {
        name: 'kept scopes, in git order, both key forms',
        entries: [['unknown', 'osxkeychain'], ['system', 'sys-helper'], ['global', 'glob-helper'], ['global', '!gh auth git-credential', url]],
        effective: ['credential.helper=osxkeychain', 'credential.helper=sys-helper', 'credential.helper=glob-helper', `${url}=!gh auth git-credential`],
      },
      {
        name: 'a repo’s own helper never comes back, plain or for a URL, local, worktree or command line',
        entries: [['unknown', 'osxkeychain'], ['local', '!touch /tmp/planted'], ['local', '!touch /tmp/planted-url', url], ['worktree', '!touch /tmp/planted-wt'], ['command', '!touch /tmp/planted-cmd']],
        effective: ['credential.helper=osxkeychain'],
      },
      {
        name: 'a newline in a repo’s value cannot pass for a line of a kept scope',
        entries: [['local', 'x\nglobal\t!touch /tmp/smuggled'], ['local', 'x\nglobal\ncredential.helper\n!touch /tmp/smuggled2'], ['system', 'a\nb']],
        effective: ['credential.helper=a\nb'],
      },
      {
        name: 'an empty value of a kept scope is the person’s reset: osxkeychain turned off, only store takes effect',
        entries: [['unknown', 'osxkeychain'], ['global', ''], ['global', 'store']],
        effective: ['credential.helper=store'],
      },
      { name: 'a key that is no helper key is not taken', entries: [['global', 'x', 'credential.helperx'], ['global', 'y', 'credential.useHttpPath']], effective: [] },
    ];
    for (const row of table) {
      asked.length = 0;
      const env = await safeGitEnv(gitWith(row.entries), '/repo', 1000, { credentials: true });
      assert.deepEqual(effective(env), row.effective, row.name);
      assert.deepEqual(asked, ['/'], `${row.name}: read in /, not in the repo`);
      // The empty value that drops whatever the repo's own config names still comes before every kept helper.
      assert.equal(pairsOf(env).find(([key]) => key === 'credential.helper')![1], '', row.name);
    }
  });

  it('runs no repo-local credential helper on a real git, plain or for a URL, and still runs the person’s own', async (t) => {
    const dir = scratch(t, 'git-safe-helpers');
    const repo = path.join(dir, 'repo');
    mkdirSync(repo);
    const marks = path.join(dir, 'marks');
    mkdirSync(marks);
    const config = path.join(dir, 'gitconfig');
    const mark = (name: string) => `!touch '${path.join(marks, name)}'; true`;
    const git = (file: string[], ...args: string[]) => execFileSync('git', [...file, ...args], { stdio: 'pipe', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config } });
    git([], 'init', '-q', repo);
    git(['config', '--file', config], 'credential.helper', mark('global'));
    git(['config', '--file', config], 'credential.https://example.com.helper', mark('global-url'));
    git(['-C', repo], 'config', 'credential.helper', mark('local'));
    git(['-C', repo], 'config', 'credential.https://example.com.helper', mark('local-url'));
    const fill = (env: Record<string, string>) =>
      spawnSync('git', ['-C', repo, 'credential', 'fill'], { input: 'protocol=https\nhost=example.com\n\n', stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'true', ...env } });
    // Without the switch every helper runs: the plants work.
    fill({});
    assert.deepEqual(readdirSync(marks).sort(), ['global', 'global-url', 'local', 'local-url']);
    for (const name of readdirSync(marks)) rmSync(path.join(marks, name));
    // The fixed keys alone (main today): the empty value comes last, above every file, and resets the URL helpers too.
    fill({ ...GIT_NO_PROGRAMS_ENV });
    assert.deepEqual(readdirSync(marks), [], 'the empty credential.helper drops a repo’s URL helper as well');
    const reader: Runner = (command, args, options) => run(command, args, { ...options, env: { ...options.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: config } });
    fill(await safeGitEnv(reader, repo, 20_000, { credentials: true }));
    assert.deepEqual(readdirSync(marks).sort(), ['global', 'global-url'], 'the person’s own run, the repo’s do not');
  });

  it('gives the updater fetch the helper of the built-in scope, and not the repo own', async () => {
    const seen: Array<Record<string, string>> = [];
    const git = gitWith([['unknown', 'osxkeychain'], ['local', '!touch /tmp/planted']]);
    const dir = scratch(null, 'git-safe-updater');
    // A clone of a private https origin; the fetch is the only command that must see the helper.
    const runner: Runner = async (command, args, options) => {
      if (command !== 'git') return result({ code: 1 });
      if (args[0] === 'config') return git(command, args, options);
      if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') return result({ code: 0, stdout: `${dir}\n` });
      if (args[0] === 'remote') return result({ code: 0, stdout: 'https://github.com/example/private.git\n' });
      if (args[0] === 'fetch') seen.push(options.env ?? {});
      return result({ code: 1 });
    };
    const updater = new Updater({
      root: dir,
      current: '0.0.1',
      run: runner,
      cacheFile: path.join(dir, 'cache', 'updates.json'),
      uid: 501,
      pid: process.pid,
      startedAt: 0,
      saveTabs: async () => {},
      tabsRestored: () => true,
      detach: () => {},
      recordFile: path.join(dir, 'last-update.json'),
      log: () => {},
      freezePage: async () => {},
      thawPage: () => {},
      nodeVersion: '24.11.0',
      now: () => 1_800_000_000_000,
      restartDelayMs: 0,
      gitEnv: () => safeGitEnv(runner, dir, 1000, { credentials: true }),
    });
    await updater.check('manual');
    assert.ok(seen.length > 0, 'the updater fetched');
    assert.deepEqual(effective(seen[0]!), ['credential.helper=osxkeychain']);
  });
});
