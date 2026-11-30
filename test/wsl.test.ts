import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runCheckup } from '../src/checkup.ts';
import type { Runner } from '../src/run.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { WSL_FILES_ADVICE, WSL_IDLE_ADVICE, onWindowsDrive, wslLines, wslNotes } from '../src/wsl.ts';
import { result } from './helpers.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let tmp = '';
before(() => {
  tmp = mkdtempSync(path.join(tmpdir(), 'sb-wsl-'));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A fake /proc/version in the temp folder; `readText` reads only that, never the real /proc. */
function fakeProc(version: string | null) {
  const file = path.join(tmp, `proc-version-${Math.random().toString(36).slice(2)}`);
  if (version !== null) writeFileSync(file, version);
  const reads: string[] = [];
  const readText = (f: string): string | null => {
    reads.push(f);
    if (f !== '/proc/version') return null;
    try {
      return readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };
  return { readText, reads };
}

const WSL_KERNEL = 'Linux version 5.15.167.4-microsoft-standard-WSL2 (root@1c602f52c2e4) (gcc (GCC) 11.2.0) #1 SMP Tue Nov 5 00:21:55 UTC 2024\n';
const PLAIN_KERNEL = 'Linux version 6.8.0-45-generic (buildd@lcy02) (x86_64-linux-gnu-gcc-13) #45-Ubuntu SMP\n';
const identity = (p: string): string => p;
const HOME_DIRS = { bulbboardHome: '/home/ada/.config/bulbboard', clone: '/home/ada/bulbboard' };

describe('WSL detection for the notes', () => {
  it('is nothing on plain Linux, and reads no file but /proc/version', () => {
    const proc = fakeProc(PLAIN_KERNEL);
    assert.equal(wslNotes({ env: {}, readText: proc.readText }, HOME_DIRS, identity), null);
    assert.deepEqual(proc.reads, ['/proc/version']);
  });

  it('is nothing when /proc/version cannot be read (macOS)', () => {
    assert.equal(wslNotes({ env: {}, readText: fakeProc(null).readText }, HOME_DIRS, identity), null);
  });

  it('knows WSL from WSL_DISTRO_NAME', () => {
    assert.ok(wslNotes({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, readText: fakeProc(PLAIN_KERNEL).readText }, HOME_DIRS, identity));
  });

  it('knows WSL from the kernel name in /proc/version', () => {
    assert.ok(wslNotes({ env: {}, readText: fakeProc(WSL_KERNEL).readText }, HOME_DIRS, identity));
  });
});

describe('WSL idle shutdown (item 1)', () => {
  const notes = wslNotes({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, readText: fakeProc(null).readText }, HOME_DIRS, identity)!;

  it('names the exact settings, the Windows file, and that a wsl.exe session must stay open', () => {
    assert.equal(notes.idle, WSL_IDLE_ADVICE);
    assert.match(WSL_IDLE_ADVICE, /\[general\]\s*instanceIdleTimeout=-1/);
    assert.match(WSL_IDLE_ADVICE, /\[wsl2\]\s*vmIdleTimeout=-1/);
    assert.match(WSL_IDLE_ADVICE, /%UserProfile%\\\.wslconfig/);
    assert.match(WSL_IDLE_ADVICE, /wsl --shutdown/);
    assert.match(WSL_IDLE_ADVICE, /wsl\.exe session/);
    assert.match(WSL_IDLE_ADVICE, /about 15 seconds/);
  });

});

const help =
  'Usage: claude\n  --bg\n  --resume\n  -n, --name <name>\n  --model <model>\n  --effort <level>\nCommands:\n  agents\n  attach\n  logs\n  stop\n  rm\n  mcp\n';
const runner: Runner = async (_command, args) =>
  args[0] === '--version' ? result({ stdout: '2.1.400' }) : args[0] === '--help' ? result({ stdout: help }) : result({ stdout: '[]' });
const base = { run: runner, timeoutMs: 1000, limits: null, transcripts: null };

function stateInputs(checkup: StateInputs['checkup']): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions: [], skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as never,
    orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    operator: 'Ada',
  } as StateInputs;
}

describe('the checkup and Health under WSL (item 1)', () => {
  const notes = wslNotes({ env: { WSL_DISTRO_NAME: 'Ubuntu' }, readText: fakeProc(null).readText }, HOME_DIRS, identity)!;

  it('the checkup report carries the notes, and Health says the idle line once, not as a Claude Code change', async () => {
    const report = await runCheckup({ ...base, wsl: notes });
    assert.equal(report.wsl?.idle, WSL_IDLE_ADVICE);
    const state = buildState(stateInputs(report));
    assert.equal(state.warnings.filter((w) => w === WSL_IDLE_ADVICE).length, 1);
    for (const need of state.needsYou) if (need.kind === 'checkup') assert.deepEqual(need.failed.filter((f) => /wsl/i.test(f)), [], 'not a changed Claude Code surface');
    assert.equal(report.checks.filter((c) => /wsl/i.test(c.surface)).length, 0);
  });

  it('says nothing off WSL', async () => {
    const report = await runCheckup({ ...base, wsl: null });
    assert.equal(report.wsl ?? null, null);
    assert.deepEqual(buildState(stateInputs(report)).warnings, []);
  });

  it('bulbboard checkup prints the lines', () => {
    const lines = wslLines(notes);
    assert.equal(lines.length, 1);
    assert.ok(lines[0]?.startsWith('WARN  WSL'));
    assert.ok(lines[0]?.includes(WSL_IDLE_ADVICE));
    assert.deepEqual(wslLines(null), []);
  });
});

describe('files under /mnt/<drive> (item 3)', () => {
  const env = { WSL_DISTRO_NAME: 'Ubuntu' };
  const notesFor = (dirs: { bulbboardHome: string; clone: string }, real: (p: string) => string = identity) => wslNotes({ env, readText: fakeProc(null).readText }, dirs, real)!;

  it('knows a Windows drive path', () => {
    for (const p of ['/mnt/c', '/mnt/c/Users/ada', '/mnt/D/code/x', '/mnt/c/']) assert.equal(onWindowsDrive(p), true, p);
    for (const p of ['/home/ada', '/mnt', '/mnt/cc/x', '/mnt/wsl/x', '/mnt/c-backup', '/data/mnt/c/x', 'mnt/c/x']) assert.equal(onWindowsDrive(p), false, p);
  });

  it('is silent with both folders on ext4', () => {
    assert.equal(notesFor(HOME_DIRS).files, null);
  });

  it('warns about BULBBOARD_HOME (or the default config folder) under /mnt/c, and says to use ext4', () => {
    const files = notesFor({ bulbboardHome: '/mnt/c/Users/ada/.config/bulbboard', clone: '/home/ada/bulbboard' }).files!;
    assert.ok(files.includes('/mnt/c/Users/ada/.config/bulbboard'));
    assert.ok(!files.includes('/home/ada/bulbboard'));
    assert.match(files, /chmod/);
    assert.match(files, /600/);
    assert.match(files, /ext4/);
    assert.ok(files.includes(WSL_FILES_ADVICE));
  });

  it('warns about the clone under /mnt/d', () => {
    const files = notesFor({ bulbboardHome: '/home/ada/.config/bulbboard', clone: '/mnt/d/code/bulbboard' }).files!;
    assert.ok(files.includes('/mnt/d/code/bulbboard'));
    assert.ok(!files.includes('/home/ada/.config'));
  });

  it('names both when both are there', () => {
    const files = notesFor({ bulbboardHome: '/mnt/c/sb', clone: '/mnt/c/clone' }).files!;
    assert.ok(files.includes('/mnt/c/sb') && files.includes('/mnt/c/clone'));
  });

  it('follows a link: an ext4 path that really lies on /mnt/c', () => {
    const files = notesFor({ bulbboardHome: '/home/ada/sb-link', clone: '/home/ada/bulbboard' }, (p) => (p === '/home/ada/sb-link' ? '/mnt/c/real/sb' : p)).files!;
    assert.ok(files.includes('/home/ada/sb-link') && files.includes('/mnt/c/real/sb'));
  });

  it('shows in the report, in Health and in the checkup lines', async () => {
    const notes = notesFor({ bulbboardHome: '/mnt/c/sb', clone: '/home/ada/x' });
    const report = await runCheckup({ run: async () => result({ stdout: 'Usage: claude\n' }), timeoutMs: 1000, limits: null, transcripts: null, wsl: notes });
    assert.equal(report.wsl?.files, notes.files);
    assert.ok(buildState(stateInputs(report)).warnings.includes(notes.files!), 'listed on Health');
    assert.equal(wslLines(notes).length, 2);
  });
});

/** Every file under `dir` with one of `extensions`, as a path relative to the repo. */
function sources(dir: string, extensions: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...sources(rel, extensions));
    else if (extensions.some((e) => entry.name.endsWith(e))) found.push(rel);
  }
  return found;
}

describe('127.0.0.1, never localhost, in what Bulbboard binds and prints (item 2)', () => {
  const files = [...sources('src', ['.ts']), ...sources('public', ['.js', '.html']), ...sources('bin', ['.mjs']), ...sources('scripts', ['.ts', '.sh']).filter((f) => !f.includes('mutations'))];

  it('no printed or opened page link uses localhost', () => {
    const offenders: string[] = [];
    for (const file of files) {
      readFileSync(path.join(ROOT, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (!/https?:\/\/localhost|`localhost:\$\{|'localhost:\$\{/i.test(line)) return;
          // The two places the server accepts a Host or Origin of localhost from a browser; never a link it shows.
          if (file === path.join('src', 'server.ts') && /req\.headers\.host ===|origin ===/.test(line)) return;
          offenders.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    assert.deepEqual(offenders, []);
  });

  it('every listen call binds the literal 127.0.0.1', () => {
    const bad: string[] = [];
    let seen = 0;
    for (const file of files) {
      readFileSync(path.join(ROOT, file), 'utf8')
        .split('\n')
        .forEach((line, i) => {
          if (!/\.listen\(/.test(line)) return;
          seen++;
          if (!line.includes("'127.0.0.1'")) bad.push(`${file}:${i + 1}: ${line.trim()}`);
        });
    }
    assert.ok(seen >= 2, 'the server and the demo server are found');
    assert.deepEqual(bad, []);
  });

  it('the link the server prints and the CLI link are built on 127.0.0.1', () => {
    assert.match(readFileSync(path.join(ROOT, 'src/main.ts'), 'utf8'), /const url = `http:\/\/127\.0\.0\.1:\$\{port\}\/#token=/);
  });

  it('bulbboard url prints a 127.0.0.1 link, with the port from BULBBOARD_PORT or the settings', async () => {
    const home = path.join(tmp, 'cli-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ port: 4999 }));
    const run = (env: Record<string, string>) =>
      new Promise<string>((resolve, reject) =>
        execFile(process.execPath, [path.join(ROOT, 'bin/bulbboard.mjs'), 'url'], { timeout: 30_000, env: { PATH: process.env.PATH ?? '', BULBBOARD_HOME: home, BULBBOARD_TOKEN: 't0k', ...env } }, (err, stdout) =>
          err ? reject(err) : resolve(stdout.trim()),
        ),
      );
    assert.equal(await run({}), 'http://127.0.0.1:4999/#token=t0k');
    assert.equal(await run({ BULBBOARD_PORT: '4750' }), 'http://127.0.0.1:4750/#token=t0k');
    assert.ok(statSync(home).isDirectory());
  });
});
