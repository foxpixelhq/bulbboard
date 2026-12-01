// What the server leaves in server.log (src/log.ts): lines with a time, a file that does not grow without end,
// and the reason a crash ends with.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOG_CAP_BYTES, describeReason, installCrashHandlers, keepLogTrimmed, logLine, trimLog } from '../src/log.ts';
import { scratch, startBulbboard } from './helpers.ts';

const LOG_MODULE = fileURLToPath(new URL('../src/log.ts', import.meta.url));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z /;

describe('logLine', () => {
  it('starts with the UTC time, then the part that spoke in brackets, then the message', () => {
    assert.equal(logLine('server', 'listening on 4747', new Date('2026-12-01T10:20:30.456Z')), '2026-12-01T10:20:30.456Z [server] listening on 4747');
    assert.match(logLine('crash', 'x'), ISO);
  });
});

describe('trimLog', () => {
  it('keeps the old log aside as <file>.1 and empties the file in place, only when it is over the cap, and never throws', async (t) => {
    const dir = scratch(t, 'log');
    const file = path.join(dir, 'server.log');
    assert.equal(await trimLog(file, 10), null, 'no file: nothing to do');

    writeFileSync(file, '0123456789');
    assert.equal(await trimLog(file, 10), null, 'at the cap: left alone');
    assert.equal(readFileSync(file, 'utf8'), '0123456789');
    assert.equal(existsSync(`${file}.1`), false);

    // The login item holds the file open for append: what it writes after the trim lands in the same file, at its start.
    const held = openSync(file, 'a');
    const inode = statSync(file).ino;
    appendFileSync(file, '++');
    assert.equal(await trimLog(file, 10), 12, 'the size it had');
    assert.equal(statSync(file).size, 0);
    assert.equal(statSync(file).ino, inode, 'the same file, not a renamed one the login item would go on writing to');
    assert.equal(readFileSync(`${file}.1`, 'utf8'), '0123456789++');
    writeSync(held, 'after\n');
    closeSync(held);
    assert.equal(readFileSync(file, 'utf8'), 'after\n');

    // The next trim replaces the copy: one generation, so the log folder stays bounded.
    writeFileSync(file, 'x'.repeat(20));
    assert.equal(await trimLog(file, 10), 20);
    assert.equal(readFileSync(`${file}.1`, 'utf8'), 'x'.repeat(20));

    // The copy is as private as the log: a log launchd made may be 644, and so may an old copy.
    writeFileSync(file, 'y'.repeat(20), { mode: 0o644 });
    chmodSync(file, 0o644);
    chmodSync(`${file}.1`, 0o644);
    assert.equal(await trimLog(file, 10), 20);
    assert.equal(statSync(`${file}.1`).mode & 0o777, 0o600);
    assert.equal(await trimLog(path.join(dir, 'no', 'such', 'file.log'), 10), null);
    assert.equal(LOG_CAP_BYTES, 5 * 1024 * 1024);
  });

  it('is done by the server at its start, and says so in the log', async (t) => {
    const home = scratch(t, 'log-start');
    const appDir = path.join(home, '.config', 'bulbboard');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(path.join(appDir, 'server.log'), 'a'.repeat(LOG_CAP_BYTES + 1));
    const started = await startBulbboard({ PATH: '/usr/bin:/bin:/usr/sbin', HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: 'log-test-token', BULBBOARD_ROOTS: path.join(home, 'code') });
    t.after(() => started.stop());
    assert.equal(statSync(path.join(appDir, 'server.log.1')).size, LOG_CAP_BYTES + 1);
    assert.equal(statSync(path.join(appDir, 'server.log.1')).mode & 0o777, 0o600, 'private, like server.log');
    assert.equal(statSync(path.join(appDir, 'server.log')).size, 0);
    assert.match(started.output(), new RegExp(`^\\S+ \\[server\\] server\\.log was ${LOG_CAP_BYTES + 1} bytes, over the ${LOG_CAP_BYTES} it may have: kept as server\\.log\\.1`, 'm'));
  });
});

describe('keepLogTrimmed', () => {
  it('trims again every so often while the server runs, says so each time, and stops when told', { timeout: 15_000 }, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const dir = scratch(t, 'log-timer');
    const file = path.join(dir, 'server.log');
    writeFileSync(file, 'a'.repeat(5));
    const trimmed: number[] = [];
    let trimmedOnce: () => void = () => {};
    const next = () => new Promise<void>((resolve) => void (trimmedOnce = resolve));
    const stop = keepLogTrimmed(file, 1000, (size) => {
      trimmed.push(size);
      trimmedOnce();
    }, 10);

    t.mock.timers.tick(1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(trimmed, [], 'under the cap: nothing to say');

    appendFileSync(file, 'b'.repeat(10));
    const done = next();
    t.mock.timers.tick(1000);
    await done;
    assert.deepEqual(trimmed, [15]);
    assert.equal(statSync(file).size, 0);
    assert.equal(readFileSync(`${file}.1`, 'utf8'), 'a'.repeat(5) + 'b'.repeat(10));

    stop();
    appendFileSync(file, 'c'.repeat(30));
    t.mock.timers.tick(5000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(statSync(file).size, 30, 'stopped: left alone');
  });
});

describe('describeReason', () => {
  it('names the type and a short summary, never the values of an object: a rejection can carry a secret', () => {
    const rows: Array<[unknown, RegExp, RegExp | null]> = [
      [new Error('boom'), /^Error: boom\n\s+at /, null],
      ['plain text', /^plain text$/, null],
      ['x'.repeat(500), /^x{200}… \(500 characters\)$/, null],
      [{ code: 7, token: 's3cr3t-value' }, /^object with keys code, token$/, /s3cr3t-value/],
      [Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`key${i}`, i])), /^object with keys key0, .*, … \(30 keys\)$/, null],
      [['a', 'b'], /^array of 2$/, null],
      [42, /^number 42$/, null],
      [undefined, /^undefined$/, null],
      [null, /^null$/, null],
    ];
    for (const [reason, shown, hidden] of rows) {
      const said = describeReason(reason);
      assert.match(said, shown, String(reason));
      if (hidden) assert.doesNotMatch(said, hidden);
      assert.ok(said.length <= 400 || reason instanceof Error, 'short');
    }
  });
});

describe('installCrashHandlers', () => {
  it('writes the reason with a time before it exits with 1, for a rejection and for an exception', () => {
    const rows: Array<[string, unknown, RegExp]> = [
      ['unhandledRejection', new Error('boom'), /\[crash\] unhandled rejection: Error: boom\n\s+at /],
      ['unhandledRejection', 'plain text', /\[crash\] unhandled rejection: plain text$/],
      ['unhandledRejection', { code: 7 }, /\[crash\] unhandled rejection: object with keys code$/],
      ['uncaughtException', new TypeError('bad'), /\[crash\] uncaught exception: TypeError: bad\n\s+at /],
    ];
    for (const [event, reason, said] of rows) {
      const handlers = new Map<string, (reason: unknown) => void>();
      const steps: string[] = [];
      installCrashHandlers(
        { on: (name, fn) => void handlers.set(name, fn) },
        (code) => steps.push(`exit ${code}`),
        (line) => steps.push(line),
      );
      assert.deepEqual([...handlers.keys()].sort(), ['uncaughtException', 'unhandledRejection']);
      handlers.get(event)!(reason);
      assert.equal(steps.length, 2, event);
      assert.match(steps[0]!, ISO, `${event}: the line has a time`);
      assert.match(steps[0]!, said, event);
      assert.equal(steps[1], 'exit 1', `${event}: the reason is written first`);
    }
  });

  it('is what ends a process on a rejection nothing caught: exit 1, with the reason and a time on stderr', () => {
    for (const [what, body] of [
      ['unhandled rejection', 'Promise.reject(new Error("nobody catches this"))'],
      ['uncaught exception', 'setTimeout(() => { throw new Error("nobody catches this"); }, 0)'],
    ] as const) {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { installCrashHandlers } from ${JSON.stringify(LOG_MODULE)}; installCrashHandlers(); ${body}; setTimeout(() => {}, 5000);`], { encoding: 'utf8', timeout: 30_000 });
      assert.equal(r.status, 1, `${what}: ${r.stderr}`);
      assert.match(r.stderr, new RegExp(`^\\S+Z \\[crash\\] ${what}: Error: nobody catches this`, 'm'), what);
    }
  });
});
