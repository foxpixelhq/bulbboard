// Records the *.recorded.* fixtures in test/fixtures/ again, on made-up data: the output of claude, git
// and npm that the parsers are tested on. Run it after a Claude Code update changes a format
// (docs/testing.md, "Recorded fixtures").
//
//   node scripts/record-fixtures.ts                 everything it can: git, npm, mcp, help, untrusted, and the
//                                                   real sessions when CLAUDE_CODE_OAUTH_TOKEN is set
//   node scripts/record-fixtures.ts --only git,npm  only these steps
//   node scripts/record-fixtures.ts --keep          leave the temporary home for a look afterwards
//
// Everything runs in a temporary home (/tmp/sb-ada-*) with made-up repos (storefront, payments-api,
// ada-labs), never in your own: ~/.claude, ~/.claude.json, ~/.config/bulbboard and your repos are not
// read or written. Claude Code keeps its login in the macOS Keychain, which a temporary home cannot
// see, so the steps that start real sessions take a token from CLAUDE_CODE_OAUTH_TOKEN (`claude
// setup-token` makes one) and are skipped without it. Those sessions run on haiku at low effort, are
// named fixture-ada-*, get a one-line task each, and are stopped and removed at the end, also when a
// step fails or the time limit passes.
//
// The only change made to what the commands print: the temporary home becomes /Users/ada (normalise).
// A fixture that still holds the temporary home, your own home or user name, or a word from
// test/private-words.local.txt is not written.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The home folder the fixtures show. */
export const DEMO_HOME = '/Users/ada';
/** Where the fixtures go. */
const FIXTURES = fileURLToPath(new URL('../test/fixtures/', import.meta.url));
/** The longest a whole run may take; the sessions are removed when it passes. */
const RUN_LIMIT_MS = 15 * 60_000;
/** The longest one session's turn may take. */
const TURN_LIMIT_MS = 4 * 60_000;
/** Every real session's model and effort: the cheapest. */
const MODEL = ['--model', 'haiku', '--effort', 'low'];
/** Fixed author and dates, so commits and their ids come out the same on every run. */
const GIT_ENV = {
  GIT_AUTHOR_NAME: 'Ada Lovelace',
  GIT_AUTHOR_EMAIL: 'ada@example.com',
  GIT_COMMITTER_NAME: 'Ada Lovelace',
  GIT_COMMITTER_EMAIL: 'ada@example.com',
  GIT_AUTHOR_DATE: '2026-01-05T10:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-05T10:00:00Z',
  GIT_CONFIG_NOSYSTEM: '1',
};

/**
 * Throws unless `home` is a folder of its own, away from the real home: not the real home, not a folder
 * that holds it, not inside it, and with no .claude or .claude.json that leads into it.
 */
export function assertTempHome(home: string, realHome: string): void {
  if (!path.isAbsolute(home)) throw new Error(`refusing to record: the temporary home "${home}" is not an absolute path`);
  const real = (p: string) => (existsSync(p) ? realpathSync(p) : path.resolve(p));
  const mine = real(realHome);
  const temp = real(home);
  const inside = (child: string, parent: string) => child === parent || child.startsWith(parent.endsWith('/') ? parent : `${parent}/`);
  if (inside(temp, mine) || inside(mine, temp)) {
    throw new Error(`refusing to record: HOME ${home} is, holds or is inside your own home ${realHome}`);
  }
  for (const name of ['.claude', '.claude.json', '.config']) {
    const p = path.join(home, name);
    if (existsSync(p) && inside(realpathSync(p), mine)) throw new Error(`refusing to record: ${p} leads into your own home`);
  }
}

/** The environment of every command the script runs: only what it needs, nothing of the shell it was started from. */
export function childEnv(home: string, realHome: string, token?: string): Record<string, string> {
  assertTempHome(home, realHome);
  return {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: home,
    USER: 'ada',
    LOGNAME: 'ada',
    SHELL: '/bin/zsh',
    TERM: 'xterm-256color',
    LANG: 'en_US.UTF-8',
    TZ: 'UTC',
    TMPDIR: path.join(home, 'tmp') + '/',
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    // Connectors of the claude.ai account the token belongs to are not listed.
    ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
    npm_config_cache: path.join(home, '.npm'),
    npm_config_userconfig: path.join(home, '.npmrc'),
    npm_config_update_notifier: 'false',
    npm_config_fund: 'false',
    npm_config_audit: 'false',
    ...GIT_ENV,
    ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
  };
}

/** The one change made to recorded output: the temporary home (also as /tmp/… for /private/tmp/…) becomes /Users/ada. */
export function normalise(text: string, home: string): string {
  const forms = [home];
  if (home.startsWith('/private/')) forms.push(home.slice('/private'.length));
  let out = text;
  for (const form of forms.sort((a, b) => b.length - a.length)) out = out.split(form).join(DEMO_HOME);
  return out;
}

/** What in `text` must not go into a fixture: the temporary home (or its random part), the real home or user name, a private word. */
export function leaks(text: string, opts: { home: string; realHome: string; user: string; words: string[] }): string[] {
  const found: string[] = [];
  const lower = text.toLowerCase();
  if (text.includes(opts.home)) found.push(opts.home);
  const random = path.basename(opts.home);
  if (text.includes(random)) found.push(random);
  if (text.includes(opts.realHome)) found.push(opts.realHome);
  if (opts.user.length >= 4 && new RegExp(`\\b${opts.user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) found.push(opts.user);
  for (const word of opts.words) if (lower.includes(word.toLowerCase())) found.push(word);
  return [...new Set(found)];
}

/** The private words of test/private-words.local.txt, when the file is there. */
function privateWords(): string[] {
  const file = fileURLToPath(new URL('../test/private-words.local.txt', import.meta.url));
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .map((l) => l.replace(/#.*/, '').trim())
    .filter(Boolean);
}

// A stdio MCP server that answers initialize and nothing more: enough for `claude mcp list` to call it connected.
const DEMO_MCP = `import { createInterface } from 'node:readline';
const name = process.argv[2] ?? 'demo';
createInterface({ input: process.stdin }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  const result = msg.method === 'initialize'
    ? { protocolVersion: msg.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name, version: '1.0.0' } }
    : msg.method === 'tools/list' ? { tools: [] } : {};
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\\n');
});
`;

/** Small packages without dependencies, pinned behind their latest release: a mix of major, minor and patch bumps. */
const STOREFRONT_PACKAGE = {
  name: 'storefront',
  version: '1.0.0',
  private: true,
  dependencies: { dotenv: '16.0.0', kleur: '4.1.4', ms: '2.0.0', nanoid: '3.3.6', picocolors: '1.1.0', semver: '6.3.0' },
};

interface Outcome {
  file: string;
  written: boolean;
  note: string;
}

export interface Started {
  id: string;
  name: string;
  removed: boolean;
}

class Recorder {
  readonly home: string;
  readonly realHome = userInfo().homedir;
  readonly env: Record<string, string>;
  readonly outcomes: Outcome[] = [];
  readonly sessions: Started[] = [];
  readonly deadline = Date.now() + RUN_LIMIT_MS;
  readonly out: string;
  #words = privateWords();

  constructor(home: string, out: string, token?: string) {
    this.home = home;
    this.out = out;
    this.env = childEnv(home, this.realHome, token);
  }

  code(name: string): string {
    return path.join(this.home, 'code', name);
  }

  /** Runs a command in the temporary home; never through a shell. */
  run(command: string, args: string[], cwd = this.home, timeoutMs = 120_000): { code: number; stdout: string; stderr: string } {
    const left = this.deadline - Date.now();
    if (left <= 0) throw new Error('the time limit for the run passed');
    const r = spawnSync(command, args, { cwd, env: this.env, encoding: 'utf8', timeout: Math.min(timeoutMs, left), maxBuffer: 16 * 1024 * 1024 });
    if (r.error) throw r.error;
    return { code: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
  }

  /** git with the fixed author and dates; throws on failure. */
  git(cwd: string, ...args: string[]): string {
    const r = this.run('git', ['-c', 'init.defaultBranch=main', '-c', 'commit.gpgsign=false', ...args], cwd);
    if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);
    return r.stdout;
  }

  /** Writes a fixture, normalised, unless it leaks something private. */
  write(file: string, raw: string, note = ''): void {
    const text = normalise(raw, this.home);
    const found = leaks(text, { home: this.home, realHome: this.realHome, user: userInfo().username, words: this.#words });
    if (found.length > 0) {
      this.outcomes.push({ file, written: false, note: `not written, it holds ${found.join(', ')}` });
      return;
    }
    writeFileSync(path.join(this.out, file), text);
    this.outcomes.push({ file, written: true, note });
  }

  skip(file: string, note: string): void {
    this.outcomes.push({ file, written: false, note });
  }

  /** The made-up machine: Claude Code's settings for the temporary home, three repos and a remote for two of them. */
  setUp(): void {
    for (const dir of ['code', 'remotes', 'mcp', 'tmp', '.claude']) mkdirSync(path.join(this.home, dir), { recursive: true });
    writeFileSync(path.join(this.home, 'mcp', 'demo-server.mjs'), DEMO_MCP);
    const trusted = Object.fromEntries(
      ['storefront', 'payments-api', 'ada-labs'].map((name) => [this.code(name), { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }]),
    );
    const server = (name: string) => ({ type: 'stdio', command: 'node', args: [path.join(this.home, 'mcp', 'demo-server.mjs'), name] });
    const config = {
      hasCompletedOnboarding: true,
      theme: 'dark',
      autoUpdates: false,
      projects: trusted,
      mcpServers: { docs: server('docs'), tickets: server('tickets'), search: { type: 'http', url: 'http://127.0.0.1:9/mcp' } },
    };
    writeFileSync(path.join(this.home, '.claude.json'), JSON.stringify(config, null, 2));
    writeFileSync(path.join(this.home, '.claude', 'settings.json'), JSON.stringify({ autoUpdates: false }, null, 2));

    for (const name of ['storefront', 'payments-api']) {
      const remote = path.join(this.home, 'remotes', `${name}.git`);
      this.git(this.home, 'init', '-q', '--bare', remote);
      const repo = this.code(name);
      mkdirSync(path.join(repo, 'src'), { recursive: true });
      writeFileSync(path.join(repo, 'README.md'), `# ${name}\n\nMade-up repo for Bulbboard's recorded fixtures.\n`);
      writeFileSync(path.join(repo, '.gitignore'), 'node_modules\n');
      writeFileSync(path.join(repo, 'src', 'index.ts'), `export const service = '${name}';\n`);
      if (name === 'storefront') writeFileSync(path.join(repo, 'package.json'), JSON.stringify(STOREFRONT_PACKAGE, null, 2) + '\n');
      this.git(repo, 'init', '-q');
      this.git(repo, 'add', '-A');
      this.git(repo, 'commit', '-q', '-m', 'Start the project');
      this.git(repo, 'remote', 'add', 'origin', remote);
      this.git(repo, 'push', '-q', '-u', 'origin', 'main');
    }
    const labs = this.code('ada-labs');
    mkdirSync(labs, { recursive: true });
    writeFileSync(path.join(labs, 'README.md'), '# ada-labs\n');
    this.git(labs, 'init', '-q');
    this.git(labs, 'add', '-A');
    this.git(labs, 'commit', '-q', '-m', 'Start the notebook');
  }

  /** `git status --porcelain=v2 --branch`, as src/sources/repos.ts runs it, on a repo with an upstream and a branch without one. */
  recordGit(): void {
    const api = this.code('payments-api');
    writeFileSync(path.join(api, 'README.md'), '# payments-api\n\nRetries with backoff.\n');
    mkdirSync(path.join(api, 'src', 'retry'), { recursive: true });
    writeFileSync(path.join(api, 'src', 'retry', 'backoff.ts'), 'export const delays = [100, 200, 400];\n');
    writeFileSync(path.join(api, 'notes.md'), 'Ask about idempotency keys.\n');
    const status = (repo: string) => this.git(repo, '--no-optional-locks', 'status', '--porcelain=v2', '--branch');
    this.write('git-status-v2.upstream.recorded.txt', status(api));

    const labs = this.code('ada-labs');
    this.git(labs, 'switch', '-q', '-c', 'difference-engine-notes');
    mkdirSync(path.join(labs, 'notes'), { recursive: true });
    writeFileSync(path.join(labs, 'notes', 'tables.md'), 'Tables of differences.\n');
    writeFileSync(path.join(labs, 'notes', 'bernoulli.md'), 'Note G.\n');
    writeFileSync(path.join(labs, 'sketch.txt'), 'Columns and carriages.\n');
    this.write('git-status-v2.no-upstream.recorded.txt', status(labs));
  }

  /** `npm outdated --json` in storefront, its pinned packages installed. Needs the npm registry. */
  recordNpm(): void {
    const repo = this.code('storefront');
    const install = this.run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], repo, 300_000);
    if (install.code !== 0) return this.skip('npm-outdated.recorded.json', `npm install failed: ${install.stderr.trim().split('\n').at(-1)}`);
    const outdated = this.run('npm', ['outdated', '--json'], repo);
    if (outdated.code === 0) return this.skip('npm-outdated.recorded.json', 'npm outdated found nothing outdated');
    this.write('npm-outdated.recorded.json', outdated.stdout);
  }

  /** `claude mcp list` over three made-up servers: two that answer, one that is not there. No model call. */
  recordMcp(): void {
    const r = this.run('claude', ['mcp', 'list'], this.code('storefront'));
    this.write('claude-mcp-list.recorded.txt', r.stdout);
  }

  /**
   * `claude --help` as claude-help.<version>.recorded.txt, so an update can be compared line by line with the
   * recording before it. Claude Code started without a terminal may take --help as a prompt and run model turns,
   * so it runs under a pty (`script`), never through a pipe: claude's own stdin and output are the terminal
   * `script` makes, and only `script`'s copy of what it printed is read.
   */
  recordHelp(): void {
    const pty = (args: string[]): string => {
      // script needs its own stdin not to be a socket, so it gets /dev/null. It writes "^D" and two backspaces before
      // the first line, and the terminal turns each newline into CR LF.
      const r = spawnSync('script', ['-q', '/dev/null', 'claude', ...args], { cwd: this.home, env: this.env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 });
      return (r.stdout ?? '').replaceAll('\r', '').replace(/^\^D\u0008+/, '');
    };
    const version = /\d+\.\d+\.\d+/.exec(pty(['--version']))?.[0];
    if (!version) return this.skip('claude-help.<version>.recorded.txt', 'claude --version gave no version under the pty');
    const file = `claude-help.${version}.recorded.txt`;
    const help = pty(['--help']);
    if (!/^Usage: claude /m.test(help)) return this.skip(file, `unexpected answer: ${help.trim().slice(0, 120)}`);
    this.write(file, help);
  }

  /** `claude --bg` in a folder nobody trusted: refused before any session starts. */
  recordUntrusted(): void {
    const folder = this.code('untrusted-checkout');
    mkdirSync(folder, { recursive: true });
    const r = this.run('claude', ['--bg', '-n', 'fixture-ada-untrusted', ...MODEL, '--', 'Reply with ok.'], folder);
    if (!/Workspace not trusted/.test(r.stdout + r.stderr)) return this.skip('claude-bg-untrusted.recorded.txt', `unexpected answer: ${(r.stdout + r.stderr).trim()}`);
    this.write('claude-bg-untrusted.recorded.txt', r.stdout || r.stderr);
  }

  agents(): Array<Record<string, unknown>> {
    const r = this.run('claude', ['agents', '--json', '--all']);
    return JSON.parse(r.stdout) as Array<Record<string, unknown>>;
  }

  agentsRaw(all: boolean): string {
    return this.run('claude', ['agents', '--json', ...(all ? ['--all'] : [])]).stdout;
  }

  /** Starts a real background session and remembers it for the cleanup. */
  async start(name: string, cwd: string, prompt: string, extra: string[] = []): Promise<{ id: string; stdout: string }> {
    const r = this.run('claude', ['--bg', '-n', name, ...MODEL, ...extra, '--', prompt], cwd);
    const { parseBackgroundStart } = await import('../src/parsers/background.ts');
    const { id } = parseBackgroundStart(r.stdout);
    this.sessions.push({ id, name, removed: false });
    return { id, stdout: r.stdout };
  }

  /** Waits until `ready` holds for the session's entry in `claude agents --json --all`. */
  async waitFor(id: string, ready: (entry: Record<string, unknown>) => boolean, limitMs = TURN_LIMIT_MS): Promise<Record<string, unknown>> {
    const until = Math.min(Date.now() + limitMs, this.deadline);
    while (Date.now() < until) {
      const entry = this.agents().find((e) => e.id === id);
      if (entry && ready(entry)) return entry;
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`session ${id} did not reach the expected state in time`);
  }

  logs(id: string): string {
    return this.run('claude', ['logs', id]).stdout;
  }

  /** The real sessions: four, on haiku, each with a one-line task. */
  async recordSessions(): Promise<void> {
    const { promptState, renderScreen } = await import('../src/screen.ts');
    const turnDone = (e: Record<string, unknown>) => e.status === 'idle' && e.state !== 'working';
    const storefront = this.code('storefront');
    const api = this.code('payments-api');

    // 1. A reply of one word, in a worktree: claude --bg, claude agents while it works and after, its
    // screen, stopped, then the three answers of claude rm.
    const ready = await this.start('fixture-ada-ready', storefront, 'Reply with the single word ready. Do not use any tools.', ['-w', 'checkout-copy']);
    this.write('claude-bg-start.recorded.txt', ready.stdout);
    let busySeen = false;
    for (let i = 0; i < 10 && !busySeen; i++) {
      const raw = this.agentsRaw(false);
      if (/"status":\s*"busy"/.test(raw)) {
        this.write('claude-agents.recorded.json', raw, 'taken while fixture-ada-ready worked');
        busySeen = true;
      } else await new Promise((r) => setTimeout(r, 500));
    }
    await this.waitFor(ready.id, turnDone);
    if (!busySeen) this.write('claude-agents.recorded.json', this.agentsRaw(false), 'the turn ended before a busy reading');
    const screen = this.logs(ready.id);
    const text = await renderScreen(screen);
    if (/⏺ ready/i.test(text) && (await promptState(screen)) === 'input') this.write('claude-logs.recorded.txt', screen);
    else this.skip('claude-logs.recorded.txt', 'the screen did not show the reply and the empty field');
    this.write('claude-agents.background.recorded.json', this.agentsRaw(false));
    this.run('claude', ['stop', ready.id]);
    await this.waitFor(ready.id, (e) => e.pid === undefined);
    this.write('claude-agents.all-stopped.recorded.json', this.agentsRaw(true));

    const worktree = path.join(storefront, '.claude', 'worktrees', 'checkout-copy');
    writeFileSync(path.join(worktree, 'totals.ts'), 'export const total = (prices: number[]) => prices.reduce((a, b) => a + b, 0);\n');
    const kept = this.run('claude', ['rm', ready.id]);
    this.write('claude-rm-kept.recorded.txt', kept.stdout + kept.stderr);
    this.git(worktree, 'add', 'totals.ts');
    this.git(worktree, 'commit', '-q', '-m', 'Add totals');
    const unpushed = this.run('claude', ['rm', ready.id]);
    this.write('claude-rm-unpushed.recorded.txt', unpushed.stdout + unpushed.stderr);
    this.git(worktree, 'push', '-q', 'origin', 'HEAD');
    const removed = this.run('claude', ['rm', ready.id]);
    this.write('claude-rm.recorded.txt', removed.stdout + removed.stderr);
    if (/^removed /m.test(removed.stdout)) this.sessions.find((s) => s.id === ready.id)!.removed = true;

    // 2. A reply that ends on a question, next to a permission prompt.
    const ask = await this.start('fixture-ada-ask', api, 'Do not use any tools. Reply with exactly this text and nothing else: The report is done. Should I push the branch and open a PR?');
    const perm = await this.start('fixture-ada-perm', api, 'Run this exact shell command with the Bash tool: touch probe-file.txt', ['--permission-mode', 'manual']);
    await this.waitFor(ask.id, (e) => e.status === 'idle' && e.state === 'blocked');
    await this.waitFor(perm.id, (e) => e.status === 'waiting');
    this.write('claude-agents.waiting.recorded.json', this.agentsRaw(false));
    const asked = this.logs(ask.id);
    if ((await promptState(asked)) === 'input') this.write('claude-logs.asked.recorded.txt', asked);
    else this.skip('claude-logs.asked.recorded.txt', `the screen read as ${await promptState(asked)}, not the free field`);
    const permission = this.logs(perm.id);
    if ((await promptState(permission)) === 'question') this.write('claude-logs.permission.recorded.txt', permission);
    else this.skip('claude-logs.permission.recorded.txt', `the screen read as ${await promptState(permission)}, not a question`);

    // 3. A turn of a minute and a half, ending on a question, with prompt suggestions on: the screen
    // whole, and the replay of its tail without the field's rules.
    const long = await this.start(
      'fixture-ada-wait',
      storefront,
      "Run the shell command 'sleep 90' once with the Bash tool and nothing else. Then reply in two sentences: say the branch is ready, then ask me whether you should push it and open a pull request.",
      ['--prompt-suggestions', 'true', '--allowedTools', 'Bash(sleep 90)'],
    );
    await this.waitFor(long.id, turnDone, 5 * 60_000);
    await new Promise((r) => setTimeout(r, 8000)); // the suggestion is drawn a few seconds after the reply
    await this.classifyLong(this.logs(long.id));
  }

  /** Files the long turn's screen under the fixture whose shape it has. */
  async classifyLong(raw: string): Promise<void> {
    const { promptState, renderScreen } = await import('../src/screen.ts');
    const lines = (await renderScreen(raw)).split('\n');
    const field = lines.findLastIndex((l) => l.startsWith('❯'));
    const suggested = field !== -1 && lines[field]!.startsWith('❯ (suggestion) ');
    const ruleAbove = field > 0 && /^─{3,}/.test(lines[field - 1]!);
    const ruleBelow = lines.slice(field + 1).some((l) => /^─{3,}/.test(l));
    const state = await promptState(raw);
    const shape = !suggested || state !== 'input' ? null : ruleAbove && ruleBelow ? 'whole' : !ruleAbove && ruleBelow ? 'no-top' : !ruleAbove ? 'neither' : null;
    const files = { whole: 'claude-logs.suggestion.recorded.txt', 'no-top': 'claude-logs.suggestion-tail.recorded.txt', neither: 'claude-logs.asked-tail.recorded.txt' } as const;
    if (shape) this.write(files[shape], raw, `the long turn's screen (${shape})`);
    for (const [key, file] of Object.entries(files)) {
      if (key !== shape) this.skip(file, `the long turn's screen had ${shape ?? 'no field with a suggestion'}, not this shape`);
    }
  }

  /** Stops and removes every session started, ends the temporary home's background service, deletes the home. */
  cleanUp(keep: boolean): void {
    cleanUpHome({ home: this.home, env: this.env, sessions: this.sessions, keep });
  }
}

/**
 * Stops and removes every session of `sessions` not removed yet (marking each), ends the background
 * service the temporary home started, and deletes the home unless `keep`. Safe to call twice. Shared
 * with scripts/check-review-isolation.ts, so both clean up the same way, also on failure and Ctrl-C.
 */
export function cleanUpHome(opts: { home: string; env: Record<string, string>; sessions: Started[]; keep: boolean }): void {
  const { home, env, sessions, keep } = opts;
  const run = (args: string[]) => {
    const r = spawnSync('claude', args, { cwd: existsSync(home) ? home : undefined, env, encoding: 'utf8', timeout: 60_000 });
    return { code: r.status ?? -1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  for (const s of sessions.filter((s) => !s.removed)) {
    run(['stop', s.id]);
    let r = run(['rm', s.id]);
    if (!/^removed /m.test(r.out)) {
      const discard = /--discard-unpushed (\S+)/.exec(r.out);
      if (discard) r = run(['rm', s.id, '--discard-unpushed', discard[1]!]);
    }
    s.removed = /^removed /m.test(r.out);
  }
  const lock = path.join(home, '.claude', 'daemon.lock');
  if (existsSync(lock)) {
    const log = existsSync(path.join(home, '.claude', 'daemon.log')) ? readFileSync(path.join(home, '.claude', 'daemon.log'), 'utf8') : '';
    const socketDir = /control socket bound at (\S+)\/control\.sock/.exec(log)?.[1];
    run(['daemon', 'stop', '--any']);
    if (socketDir) endLeftovers(socketDir);
  }
  if (!keep) rmSync(home, { recursive: true, force: true });
}

/** Ends the processes still holding the temporary background service's sockets (its spare hosts), and only those. */
function endLeftovers(socketDir: string): void {
  for (let i = 0; i < 10; i++) {
    const ps = execFileSync('ps', ['-Ao', 'pid=,command='], { encoding: 'utf8' });
    const pids = ps
      .split('\n')
      .filter((line) => line.includes(`${socketDir}/`))
      .map((line) => Number(line.trim().split(/\s+/)[0]))
      .filter((pid) => pid > 0 && pid !== process.pid);
    if (pids.length === 0) return;
    if (i >= 5) for (const pid of pids) try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ }
    spawnSync('sleep', ['1']);
  }
}

/** A new, empty temporary home under /tmp, as its real path (/private/tmp/sb-ada-…; `prefix` names another kind). */
export function makeTempHome(prefix = 'sb-ada-'): string {
  return realpathSync(mkdtempSync(`/tmp/${prefix}`));
}

const STEPS = ['git', 'npm', 'mcp', 'help', 'untrusted', 'sessions'] as const;

async function main(argv: string[]): Promise<number> {
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1]!.split(',') : [...STEPS];
  const unknown = only.filter((s) => !(STEPS as readonly string[]).includes(s));
  if (unknown.length > 0) {
    console.error(`unknown step ${unknown.join(', ')}; steps: ${STEPS.join(', ')}`);
    return 2;
  }
  const keep = argv.includes('--keep');
  const token = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const home = makeTempHome();
  if (lstatSync(home).isSymbolicLink()) throw new Error('the temporary home is a link');
  const rec = new Recorder(home, FIXTURES, token);
  let failed: unknown = null;
  const stop = () => {
    rec.cleanUp(keep);
    process.exit(130);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  const watchdog = setTimeout(() => {
    console.error('the time limit passed; removing the sessions');
    stop();
  }, RUN_LIMIT_MS + 60_000);
  try {
    rec.setUp();
    if (only.includes('git')) rec.recordGit();
    if (only.includes('npm')) rec.recordNpm();
    if (only.includes('mcp')) rec.recordMcp();
    if (only.includes('help')) rec.recordHelp();
    if (only.includes('untrusted')) rec.recordUntrusted();
    if (only.includes('sessions')) {
      if (token) await rec.recordSessions();
      else console.log('sessions: skipped, CLAUDE_CODE_OAUTH_TOKEN is not set (make one with `claude setup-token`)');
    }
  } catch (err) {
    failed = err;
  } finally {
    clearTimeout(watchdog);
    rec.cleanUp(keep);
  }
  for (const o of rec.outcomes) console.log(`${o.written ? 'wrote  ' : 'skipped'} ${o.file}${o.note ? `: ${o.note}` : ''}`);
  console.log(`real sessions: ${rec.sessions.length === 0 ? 'none' : rec.sessions.map((s) => `${s.name} (${s.id}) ${s.removed ? 'removed' : 'NOT REMOVED'}`).join(', ')}`);
  if (keep) console.log(`kept the temporary home: ${home}`);
  if (failed) {
    console.error(`failed: ${failed instanceof Error ? failed.message : String(failed)}`);
    return 1;
  }
  return rec.sessions.every((s) => s.removed) ? 0 : 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
