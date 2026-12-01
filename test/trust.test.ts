// Claude Code's folder trust (src/trust.ts): how a folder's trust stands, by the rules observed on
// Claude Code 2.1.325, and writing one field of ~/.claude.json while other programs rewrite it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { claudeConfigFile, grantProblem, grantTrust, trustOf, trustedKeys, withTrust } from '../src/trust.ts';
import { scratch } from './helpers.ts';

const keys = (...list: string[]) => new Set(list);

/** A scratch home, by its real path (macOS: /var is a link to /private/var). */
function home(t: { after(fn: () => void): void }): string {
  return realpathSync(scratch(t, 'trust'));
}

function gitInit(dir: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', dir]);
}

describe('claudeConfigFile', () => {
  it('is ~/.claude.json, or .claude.json in CLAUDE_CONFIG_DIR when that is set', () => {
    assert.equal(claudeConfigFile('/Users/a', {}), '/Users/a/.claude.json');
    assert.equal(claudeConfigFile('/Users/a', { CLAUDE_CONFIG_DIR: '/tmp/c' }), '/tmp/c/.claude.json');
    assert.equal(claudeConfigFile('/Users/a', { CLAUDE_CONFIG_DIR: '  ' }), '/Users/a/.claude.json');
  });
});

describe('trustedKeys', () => {
  it('takes only entries whose hasTrustDialogAccepted is true', () => {
    const config = { projects: { '/a': { hasTrustDialogAccepted: true }, '/b': { hasTrustDialogAccepted: false }, '/c': {}, '/d': 'yes', '/e': { hasTrustDialogAccepted: 'true' } } };
    assert.deepEqual([...trustedKeys(config)], ['/a']);
    assert.deepEqual([...trustedKeys(null)], []);
    assert.deepEqual([...trustedKeys({ projects: [] })], []);
  });
});

describe('trustOf', () => {
  it('a folder trusted by its own entry', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'plain'));
    const s = await trustOf(path.join(h, 'plain'), keys(path.join(h, 'plain')), h);
    assert.equal(s.trusted, true);
    assert.equal(s.by, 'own');
    assert.equal(s.key, path.join(h, 'plain'));
  });

  it('a trusted parent covers a subfolder outside git, but not a git repo below it', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'root', 'notes'), { recursive: true });
    gitInit(path.join(h, 'root', 'app'));
    const trusted = keys(path.join(h, 'root'));
    const notes = await trustOf(path.join(h, 'root', 'notes'), trusted, h);
    assert.deepEqual([notes.trusted, notes.by, notes.from], [true, 'parent', path.join(h, 'root')]);
    const app = await trustOf(path.join(h, 'root', 'app'), trusted, h);
    assert.deepEqual([app.trusted, app.by, app.key], [false, null, path.join(h, 'root', 'app')]);
  });

  it('a trusted repo covers its subfolders and its worktrees, and the key of a worktree is its main checkout', async (t) => {
    const h = home(t);
    const repo = path.join(h, 'repo');
    gitInit(repo);
    mkdirSync(path.join(repo, 'src'));
    execFileSync('git', ['-C', repo, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'i']);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', path.join(h, 'wt')]);
    execFileSync('git', ['-C', repo, 'worktree', 'add', '-q', path.join(repo, '.claude', 'worktrees', 'x')]);
    const trusted = keys(repo);
    const src = await trustOf(path.join(repo, 'src'), trusted, h);
    assert.deepEqual([src.trusted, src.by, src.from], [true, 'repo', repo]);
    for (const wt of [path.join(h, 'wt'), path.join(repo, '.claude', 'worktrees', 'x')]) {
      const s = await trustOf(wt, trusted, h);
      assert.deepEqual([s.trusted, s.by, s.from], [true, 'repo', repo], wt);
      const untrusted = await trustOf(wt, keys(), h);
      assert.equal(untrusted.key, repo, 'Trust on a worktree writes the main checkout');
    }
  });

  it('follows links to the real folder', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'real'));
    symlinkSync(path.join(h, 'real'), path.join(h, 'link'));
    const s = await trustOf(path.join(h, 'link'), keys(path.join(h, 'real')), h);
    assert.deepEqual([s.real, s.trusted, s.by], [path.join(h, 'real'), true, 'own']);
  });

  it('a home folder entry counts (as it does for claude --bg), but Trust is never offered for home', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'x'));
    assert.equal((await trustOf(path.join(h, 'x'), keys(h), h)).by, 'parent');
    const self = await trustOf(h, keys(), h);
    assert.equal(self.trusted, false);
    assert.match(self.refused ?? '', /home folder is never trusted/);
  });

  it('a repo folder that is a link to the home folder is refused, not trusted as home', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'Developer'));
    symlinkSync(h, path.join(h, 'Developer', 'evil'));
    const s = await trustOf(path.join(h, 'Developer', 'evil'), keys(), h);
    assert.equal(s.key, h);
    assert.notEqual(s.refused, null);
  });

  it('a missing folder is untrusted and refused', async (t) => {
    const h = home(t);
    const s = await trustOf(path.join(h, 'gone'), keys(), h);
    assert.deepEqual([s.trusted, s.real, s.key], [false, null, null]);
    assert.match(s.refused ?? '', /not there/);
  });
});

describe('grantProblem', () => {
  it('refuses the root, the home folder and folders above it', () => {
    assert.match(grantProblem('/', '/Users/a') ?? '', /root/);
    assert.match(grantProblem('/Users/a', '/Users/a') ?? '', /home/);
    assert.match(grantProblem('/Users/a/', '/Users/a') ?? '', /home/);
    assert.match(grantProblem('/Users', '/Users/a') ?? '', /holds your home/);
    assert.match(grantProblem('relative', '/Users/a') ?? '', /full path/);
    assert.equal(grantProblem('/Users/a/Developer', '/Users/a'), null);
    assert.equal(grantProblem('/Users/ab', '/Users/a'), null);
  });
});

describe('withTrust', () => {
  it('changes only hasTrustDialogAccepted, in the same key order', () => {
    const config = { a: 1, projects: { '/x': { allowedTools: ['y'], hasTrustDialogAccepted: false, z: 2 } }, b: [1, 2] };
    const next = withTrust(config, ['/x', '/new']);
    assert.deepEqual(Object.keys(next), ['a', 'projects', 'b']);
    assert.deepEqual(next.projects, { '/x': { allowedTools: ['y'], hasTrustDialogAccepted: true, z: 2 }, '/new': { hasTrustDialogAccepted: true } });
    assert.equal(config.projects['/x'].hasTrustDialogAccepted, false, 'the input is not changed');
    assert.deepEqual(Object.keys(withTrust({ a: 1 }, ['/n'])), ['a', 'projects']);
  });
});

/** A config like Claude Code's: two spaces, a final newline, other fields that must stay as they are. */
function claudeLike(extra: Record<string, unknown> = {}): string {
  const config = {
    numStartups: 3,
    oauthAccount: { emailAddress: 'a@example.com', accountUuid: 'u' },
    projects: { '/keep': { hasTrustDialogAccepted: true, lastCost: 0.5, mcpServers: { s: { command: 'x', env: { K: 'v' } } } } },
    big: 1794738501656,
    unicode: 'zażółć ✓', // non-ASCII on purpose: the file is rewritten byte for byte
    ...extra,
  };
  return `${JSON.stringify(config, null, 2)}\n`;
}

const fast = { verifyAfterMs: 5, lockWaitMs: 50 };

describe('grantTrust', () => {
  it('writes the one field, keeps every other byte, the mode, and a backup of the file before', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    const before = claudeLike();
    writeFileSync(file, before, { mode: 0o600 });
    chmodSync(file, 0o640);
    const backupDir = path.join(h, '.config', 'bulbboard', 'trust-backups');
    const result = await grantTrust(['/new'], { file, backupDir, ...fast });
    assert.equal(result.ok, true);
    assert.deepEqual(result.ok && result.written, ['/new']);
    const after = readFileSync(file, 'utf8');
    const expected = JSON.parse(before);
    expected.projects['/new'] = { hasTrustDialogAccepted: true };
    assert.equal(after, `${JSON.stringify(expected, null, 2)}\n`);
    assert.equal(statSync(file).mode & 0o777, 0o640);
    const backups = readdirSync(backupDir);
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(path.join(backupDir, backups[0]!), 'utf8'), before);
    assert.equal(statSync(path.join(backupDir, backups[0]!)).mode & 0o777, 0o600);
    assert.equal(statSync(backupDir).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(h).filter((n) => n.endsWith('.tmp') || n.endsWith('.lock')), [], 'no temp file or lock left');
  });

  it('writes nothing when the folder is already trusted', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    const mtime = statSync(file).mtimeMs;
    const result = await grantTrust(['/keep'], { file, backupDir: path.join(h, 'b'), ...fast });
    assert.deepEqual(result, { ok: true, written: [], already: ['/keep'], backup: null, writes: 0 });
    assert.equal(statSync(file).mtimeMs, mtime);
  });

  it('writes through a link at the path and leaves the link', async (t) => {
    const h = home(t);
    mkdirSync(path.join(h, 'dotfiles'));
    const real = path.join(h, 'dotfiles', 'claude.json');
    writeFileSync(real, claudeLike());
    symlinkSync(real, path.join(h, '.claude.json'));
    const result = await grantTrust(['/new'], { file: path.join(h, '.claude.json'), backupDir: path.join(h, 'b'), ...fast });
    assert.equal(result.ok, true);
    assert.ok(statSync(path.join(h, '.claude.json')).isFile());
    assert.equal(JSON.parse(readFileSync(real, 'utf8')).projects['/new'].hasTrustDialogAccepted, true);
  });

  it('refuses a file that is missing or not JSON, and writes nothing', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    const missing = await grantTrust(['/n'], { file, backupDir: path.join(h, 'b'), ...fast });
    assert.equal(missing.ok, false);
    assert.match(!missing.ok ? missing.message : '', /run claude once/);
    writeFileSync(file, '{"projects": ');
    const broken = await grantTrust(['/n'], { file, backupDir: path.join(h, 'b'), ...fast });
    assert.equal(broken.ok, false);
    assert.equal(readFileSync(file, 'utf8'), '{"projects": ');
  });

  it('keeps only the newest backups', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    const backupDir = path.join(h, 'b');
    for (let i = 0; i < 4; i++) await grantTrust([`/n${i}`], { file, backupDir, keepBackups: 2, ...fast });
    assert.equal(readdirSync(backupDir).length, 2);
  });

  it('starts over when another writer renames a new file in between, so its write is not lost', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    let raced = false;
    const result = await grantTrust(['/new'], {
      file,
      backupDir: path.join(h, 'b'),
      ...fast,
      beforeRename: async () => {
        if (raced) return;
        raced = true;
        const other = JSON.parse(readFileSync(file, 'utf8'));
        other.numStartups = 99;
        writeFileSync(`${file}.other`, `${JSON.stringify(other, null, 2)}\n`);
        execFileSync('mv', [`${file}.other`, file]);
      },
    });
    assert.equal(result.ok, true);
    const after = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(after.numStartups, 99, "the other writer's change stays");
    assert.equal(after.projects['/new'].hasTrustDialogAccepted, true);
  });

  it('writes again when a writer that read before puts an older copy over the entry', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    const stale = readFileSync(file, 'utf8');
    let overwrote = false;
    const result = await grantTrust(['/new'], {
      file,
      backupDir: path.join(h, 'b'),
      ...fast,
      // Lands right after this write's rename, as a session that read the file earlier would.
      afterRename: () => {
        if (overwrote) return;
        overwrote = true;
        writeFileSync(`${file}.old`, stale);
        execFileSync('mv', [`${file}.old`, file]);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.ok && result.writes, 2, 'written, found put away, written again');
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).projects['/new'].hasTrustDialogAccepted, true);
  });

  it('tightens a backup folder that already exists with looser rights', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    const backupDir = path.join(h, 'b');
    mkdirSync(backupDir, { mode: 0o755 });
    chmodSync(backupDir, 0o755);
    assert.equal(statSync(backupDir).mode & 0o777, 0o755);
    const result = await grantTrust(['/new'], { file, backupDir, ...fast });
    assert.equal(result.ok, true);
    assert.equal(statSync(backupDir).mode & 0o777, 0o700);
    assert.equal(statSync(path.join(backupDir, readdirSync(backupDir)[0]!)).mode & 0o777, 0o600);
  });

  it('writes nothing when the file would not come back the same from parse and stringify', async (t) => {
    for (const [name, raw] of [
      ['a number above 2^53', '{\n  "id": 9007199254740993,\n  "projects": {}\n}\n'],
      ['a number spelled 1.0', '{\n  "ratio": 1.0,\n  "projects": {}\n}\n'],
      ['an exponent spelling', '{\n  "n": 1e3,\n  "projects": {}\n}\n'],
    ] as const) {
      const h = home(t);
      const file = path.join(h, '.claude.json');
      writeFileSync(file, raw);
      const result = await grantTrust(['/new'], { file, backupDir: path.join(h, 'b'), ...fast });
      assert.equal(result.ok, false, name);
      assert.match(!result.ok ? result.message : '', /would not come back the same/, name);
      assert.equal(readFileSync(file, 'utf8'), raw, `${name}: the file is untouched`);
      assert.deepEqual(readdirSync(h).filter((n) => n.includes('bulbboard')), [], `${name}: no temp file left`);
    }
  });

  it('writes a file whose strings hold braces, quotes, escapes and spaces, in any layout', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    const config = { note: 'a "two words here" } , : { word \\ and\ttab', 'key with space': [1, 2.5, -0.25, null, true], projects: {} };
    writeFileSync(file, `${JSON.stringify(config, null, 4)}\n`);
    const result = await grantTrust(['/new'], { file, backupDir: path.join(h, 'b'), ...fast });
    assert.equal(result.ok, true, !result.ok ? result.message : '');
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { ...config, projects: { '/new': { hasTrustDialogAccepted: true } } });
  });

  it('waits for Claude Code’s config lock while it is held', async (t) => {
    const h = home(t);
    const file = path.join(h, '.claude.json');
    writeFileSync(file, claudeLike());
    mkdirSync(`${file}.lock`);
    let done = false;
    let waits = 0;
    // The grant says each time it finds the lock held; the lock is let go only after the third, and
    // nothing may be written before that.
    const granting = grantTrust(['/new'], {
      file,
      backupDir: path.join(h, 'b'),
      verifyAfterMs: 5,
      lockWaitMs: 60_000,
      onLockWait: () => {
        waits++;
        assert.equal(done, false, 'still waiting while the lock is held');
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).projects?.['/new'], undefined, 'nothing written while the lock is held');
        if (waits === 3) execFileSync('rmdir', [`${file}.lock`]);
      },
    }).then((r) => {
      done = true;
      return r;
    });
    const result = await granting;
    assert.equal(result.ok, true);
    assert.equal(waits, 3);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).projects['/new'].hasTrustDialogAccepted, true);
  });

  it('against a writer that takes Claude Code’s config lock: no lost update either way', async (t) => {
    const stats = await race(t, { lock: true });
    assert.ok(stats.writes >= 8, `the writer wrote ${stats.writes} times: again before each grant`);
    assert.equal(stats.regressions, 0, 'Bulbboard never put an older copy over the writer');
    assert.deepEqual(stats.writesPerGrant, [1, 1, 1, 1, 1, 1, 1, 1], 'the writer waited for each write, so none was put away');
    assert.equal(stats.final.counter, stats.last, "the writer's last write is in the file");
    for (const key of stats.granted) assert.equal(stats.final.projects[key]?.hasTrustDialogAccepted, true, key);
    assert.equal(stats.final.oauthAccount.emailAddress, 'a@example.com');
  });

  it('against a writer that takes no lock: every entry it put away before the check is written again', async (t) => {
    // Its own lost updates are not asserted here: without a lock shared by both, the rename itself
    // (about half a millisecond on APFS) is a window no check can close (docs/security-model.md).
    // Nor can the check catch a save that lands after it: a writer held up between its read and its rename
    // for longer than the check waits (here 60 ms, which a busy machine's scheduler can take) puts the
    // entry away for good. The writer is made to do that once, at the fourth grant; any other entry may be
    // missing only for the same reason, and the writer's log must show the save that did it.
    const stats = await race(t, { lock: false, stallGrant: 3 });
    assert.ok(stats.writes >= 8, `the writer wrote ${stats.writes} times`);
    assert.equal(stats.final.counter, stats.last, "the writer's last write is in the file");
    assert.equal(stats.final.projects['/repo-3']?.hasTrustDialogAccepted, undefined, 'the save after the check put /repo-3 away');
    assert.equal(stats.putAwayAfterCheck('/repo-3').length, 1, "the writer's log shows that save");
    for (const key of stats.granted) {
      const kept = stats.final.projects[key]?.hasTrustDialogAccepted === true;
      assert.ok(kept || stats.putAwayAfterCheck(key).length > 0, `${key} is in the file, or a save that read before its write landed after its check`);
    }
  });
});

/**
 * Grants eight entries one after the other while another process rewrites the file in a loop, as a
 * Claude Code session does: read, change one field, wait a little, write a temp file, rename it over.
 * With `lock` it takes <file>.lock (a folder) around that, as Claude Code does where its lock is on. It
 * counts the times it found its own last write undone (`regressions`), and logs each write: when it
 * read the file, what projects it read, and when its rename landed. With `stallGrant` it reads the file
 * while that grant waits to rename, and saves only after the grant has checked its write and returned: a
 * session held up longer than the check's wait, as one on a busy machine can be.
 */
/** How long the race's writer runs at most: well past the test's own limit, so only a writer left behind meets it. */
const WRITER_MS = 180_000;

async function race(t: { after(fn: () => void): void }, { lock, stallGrant }: { lock: boolean; stallGrant?: number }) {
  const h = home(t);
  const file = path.join(h, '.claude.json');
  writeFileSync(file, claudeLike({ counter: 0 }), { mode: 0o600 });
  const writer = spawn(process.execPath, [
    '-e',
    `
    const fs = require('node:fs');
    const [file, lock] = process.argv.slice(1);
    let last = 0, regressions = 0, writes = 0;
    const log = [];
    const now = () => Number(process.hrtime.bigint()) / 1e6;
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    // A test that failed before it wrote .stop or .release must not leave this loop running for good.
    const deadline = Date.now() + Number(process.argv[3]);
    const over = () => Date.now() > deadline;
    while (!fs.existsSync(file + '.stop') && !over()) {
      if (lock === '1') for (;;) { try { fs.mkdirSync(file + '.lock'); break; } catch { sleep(1); } }
      const read = now();
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (fs.existsSync(file + '.stall')) {
        fs.renameSync(file + '.stall', file + '.stalled');
        while (!fs.existsSync(file + '.release') && !over()) sleep(2);
      }
      if (c.counter < last) regressions++;
      c.counter = last + 1;
      sleep(lock === '1' ? Math.random() * 4 : 2 + Math.random() * 6);
      fs.writeFileSync(file + '.w.tmp', JSON.stringify(c, null, 2) + '\\n');
      fs.renameSync(file + '.w.tmp', file);
      log.push({ read, renamed: now(), projects: Object.keys(c.projects ?? {}) });
      if (lock === '1') fs.rmdirSync(file + '.lock');
      last = c.counter; writes++;
      sleep(lock === '1' ? Math.random() * 3 : 4 + Math.random() * 12);
    }
    process.stdout.write(JSON.stringify({ last, regressions, writes, log }));
    `,
    file,
    lock ? '1' : '0',
    String(WRITER_MS),
  ]);
  // Ended with the test whatever happened in it, and by its own deadline (WRITER_MS) should this process go first.
  t.after(() => writer.kill('SIGKILL'));
  let out = '';
  writer.stdout.on('data', (d) => (out += d));
  const exited = new Promise((resolve) => writer.on('exit', resolve));
  const granted: string[] = [];
  const writesPerGrant: number[] = [];
  /** When each grant's last rename landed (its write the check after it read again). */
  const lastRename = new Map<string, number>();
  // The system's monotonic clock, the same in the writer: performance.timeOrigin + now() is each process's wall
  // clock at its start plus the time since, and two processes drift apart by the wall clock's adjustments in
  // between (measured: 0.25 ms after 20 s on an idle Mac), past the millisecond the check below allows.
  const now = () => Number(process.hrtime.bigint()) / 1e6;
  const wait = async (until: () => boolean) => {
    for (let polls = 0; !until(); polls++) {
      assert.ok(polls < 4000, 'the writer answers');
      await new Promise((r) => setTimeout(r, 2));
    }
  };
  // The counter in the file is the writer's signal: each grant starts only after it has written again,
  // so the grants overlap its writing whatever the machine's speed.
  const counter = () => (JSON.parse(readFileSync(file, 'utf8')) as { counter: number }).counter;
  for (let i = 0; i < 8; i++) {
    const seen = counter();
    for (let polls = 0; counter() <= seen; polls++) {
      assert.ok(polls < 4000, 'the writer writes');
      await new Promise((r) => setTimeout(r, 5));
    }
    const key = `/repo-${i}`;
    let stalled = false;
    const r = await grantTrust([key], {
      file,
      backupDir: path.join(h, 'b'),
      verifyAfterMs: VERIFY_MS,
      lockWaitMs: 2000,
      attempts: 20,
      // The stalled writer reads the file before this rename; it is let go after the grant returned.
      beforeRename: async () => {
        if (i !== stallGrant || stalled) return;
        stalled = true;
        writeFileSync(`${file}.stall`, '');
        await wait(() => existsSync(`${file}.stalled`));
      },
      afterRename: () => lastRename.set(key, now()),
    });
    if (stalled) writeFileSync(`${file}.release`, '');
    assert.equal(r.ok, true, !r.ok ? r.message : '');
    granted.push(key);
    if (r.ok) writesPerGrant.push(r.writes);
  }
  writeFileSync(`${file}.stop`, '');
  await exited;
  const stats = JSON.parse(out) as { last: number; regressions: number; writes: number; log: Array<{ read: number; renamed: number; projects: string[] }> };
  const final = JSON.parse(readFileSync(file, 'utf8'));
  /**
   * The writer's saves that put `key` away after the grant had checked its write: read before the grant's
   * last rename, without the key, and renamed after that check, which reads again VERIFY_MS after the
   * rename at the earliest (less the millisecond a timer may fire early, as Node counts its time in whole ms).
   */
  const putAwayAfterCheck = (key: string) => {
    const at = lastRename.get(key)!;
    return stats.log.filter((w) => w.read < at && !w.projects.includes(key) && w.renamed > at + VERIFY_MS - 1);
  };
  return { ...stats, granted, writesPerGrant, final, putAwayAfterCheck };
}

/** How long a race's grant waits after its write before it reads the file again (verifyAfterMs). */
const VERIFY_MS = 60;
