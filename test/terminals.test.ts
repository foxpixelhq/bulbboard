import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import { EARLY_EXIT_MS, Scrollback, TerminalManager } from '../src/terminals.ts';
import { fakePtys } from './helpers.ts';

/** Enough of a ws socket for the manager: send, close, bufferedAmount, and message/close events. */
function fakeSocket() {
  const emitter = new EventEmitter();
  const sent: unknown[] = [];
  const socket = Object.assign(emitter, {
    sent,
    closed: false,
    closeCode: null as number | null,
    /** What ws has queued and the page has not taken yet. */
    bufferedAmount: 0,
    send: (text: string) => void sent.push(JSON.parse(text)),
    close: (code?: number) => {
      socket.closed = true;
      socket.closeCode = code ?? null;
    },
  });
  return socket;
}

const asWs = (s: ReturnType<typeof fakeSocket>) => s as unknown as WebSocket;

describe('the update tab', () => {
  const brew = { kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'brew', version: '1.3.0', bin: '/opt/homebrew/bin/brew' } as const;
  const npm = { kind: 'update', label: 'Update Bulbboard to 1.3.0', manager: 'npm', version: '1.3.0', bin: '/usr/local/bin/npm' } as const;

  it('runs exactly brew update && brew upgrade foxpixelhq/tap/bulbboard, brew as an argument, with the manager first on PATH, in the home folder', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/home/dev' });
    const info = manager.open(brew);
    assert.ok(!('error' in info));
    assert.equal(info.command, 'brew update && brew upgrade foxpixelhq/tap/bulbboard');
    const pty = ptys.spawned[0]!;
    // brew's path is $0 of a fixed script, never part of its text: update first, so brew sees the tap's new formula.
    assert.deepEqual([pty.file, pty.args, pty.cwd], ['/bin/sh', ['-c', '"$0" update && "$0" upgrade foxpixelhq/tap/bulbboard', '/opt/homebrew/bin/brew'], '/home/dev']);
    assert.ok(pty.env?.PATH?.startsWith('/opt/homebrew/bin:'), pty.env?.PATH);
  });

  it("tells onEnd the exit code and the end of the output, so a failed update can quote the manager's line", () => {
    const ptys = fakePtys();
    const ended: Array<[number | null, string]> = [];
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h', onEnd: (info, output) => void ended.push([info.exitCode, output]) });
    manager.open(brew);
    const pty = ptys.spawned[0]!;
    pty.emit(`${'x'.repeat(20_000)}\r\n\x1b[33mWarning:\x1b[0m foxpixelhq/tap/bulbboard 1.0.3 already installed\r\n`);
    pty.exit(0);
    assert.equal(ended.length, 1);
    assert.equal(ended[0]![0], 0);
    assert.ok(ended[0]![1].endsWith('foxpixelhq/tap/bulbboard 1.0.3 already installed\r\n'), 'the end of the output');
    assert.ok(ended[0]![1].length <= 8 * 1024, `only its end: ${ended[0]![1].length}`);
  });

  it('runs exactly npm install -g bulbboard@X.Y.Z --no-fund --no-audit', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const info = manager.open(npm);
    assert.ok(!('error' in info));
    assert.equal(info.command, 'npm install -g bulbboard@1.3.0 --no-fund --no-audit');
    assert.deepEqual([ptys.spawned[0]!.file, ptys.spawned[0]!.args], ['/usr/local/bin/npm', ['install', '-g', 'bulbboard@1.3.0', '--no-fund', '--no-audit']]);
  });

  it('takes its command from manager and version only: other fields of the spec change nothing', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    manager.open({ ...brew, command: 'rm -rf /', args: ['--evil'], file: '/bin/bash', script: 'rm -rf /' } as never);
    assert.deepEqual([ptys.spawned[0]!.file, ptys.spawned[0]!.args], ['/bin/sh', ['-c', '"$0" update && "$0" upgrade foxpixelhq/tap/bulbboard', '/opt/homebrew/bin/brew']]);
  });

  it('refuses a version that is not a plain X.Y.Z, a manager it does not know and a binary that is not a full path', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 9, home: '/h' });
    const bad = [
      { ...npm, version: '1.3.0; rm -rf /' },
      { ...npm, version: '--registry=https://evil.test' },
      { ...npm, version: '1.3.0-rc.1' },
      { ...npm, version: '' },
      { ...brew, version: 'latest' },
      { ...npm, manager: 'sh' },
      { ...npm, bin: 'npm' },
      { ...npm, bin: '' },
    ];
    for (const spec of bad) {
      const refused = manager.open(spec as never);
      assert.ok('error' in refused && refused.code === 'failed', JSON.stringify(spec));
    }
    assert.equal(ptys.spawned.length, 0, 'nothing was started');
  });

  it('tells its owner when the tab ends, with the exit code, and only for an ended process', () => {
    const ptys = fakePtys();
    const ended: Array<[string, string, number | null]> = [];
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h', onEnd: (t) => void ended.push([t.id, t.kind, t.exitCode]) });
    const info = manager.open(npm);
    assert.ok(!('error' in info));
    assert.deepEqual(ended, []);
    ptys.spawned[0]!.exit(243);
    assert.deepEqual(ended, [[info.id, 'update', 243]]);
  });

  it('a listener that throws does not stop the terminal ending', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h', onEnd: () => { throw new Error('boom'); } });
    const info = manager.open(npm);
    assert.ok(!('error' in info));
    ptys.spawned[0]!.exit(0);
    assert.equal(manager.list()[0]!.exited, true);
  });
});

describe('TerminalManager', () => {
  it('attaches with claude attach, replays scrollback to a new socket and forwards input and resize', async () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/home/dev' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'Orchestrator' });
    assert.ok(!('error' in info));
    const pty = ptys.spawned[0]!;
    assert.deepEqual([pty.file, pty.args, pty.cwd], ['claude', ['attach', 'aaaaaaa1'], '/home/dev']);

    pty.emit('screen one');
    const socket = fakeSocket();
    assert.equal(manager.connect(info.id, asWs(socket)), true);
    assert.deepEqual(socket.sent, [{ t: 'o', d: 'screen one' }]);
    pty.emit('more');
    assert.deepEqual(socket.sent.at(-1), { t: 'o', d: 'more' });

    socket.emit('message', JSON.stringify({ t: 'i', d: 'hello\r' }));
    socket.emit('message', JSON.stringify({ t: 'r', cols: 100, rows: 30 }));
    socket.emit('message', JSON.stringify({ t: 'r', cols: 100000, rows: 30 }));
    socket.emit('message', 'not json');
    assert.deepEqual(pty.writes, ['hello\r']);
    assert.deepEqual(pty.resizes, [[100, 30]], 'the size it can take, not 100000 columns');
  });

  it('writes nothing a socket sends once it is closing (ws still reports those frames)', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    assert.ok(!('error' in info));
    const socket = Object.assign(fakeSocket(), { readyState: 1 });
    manager.connect(info.id, asWs(socket));
    socket.emit('message', JSON.stringify({ t: 'i', d: 'open\r' }));
    socket.readyState = 2;
    socket.emit('message', JSON.stringify({ t: 'i', d: 'closing\r' }));
    socket.emit('message', JSON.stringify({ t: 'r', cols: 90, rows: 20 }));
    socket.readyState = 3;
    socket.emit('message', JSON.stringify({ t: 'i', d: 'closed\r' }));
    assert.deepEqual(ptys.spawned[0]!.writes, ['open\r']);
    assert.deepEqual(ptys.spawned[0]!.resizes, []);
  });

  it('reuses the open terminal for the same session and enforces the limit', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 2, home: '/h' });
    const a = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    const again = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    assert.ok(!('error' in a) && !('error' in again));
    assert.equal(a.id, again.id);
    manager.open({ kind: 'claude', cwd: '/code/new', label: 'new' });
    const third = manager.open({ kind: 'attach', target: 'aaaaaaa2', label: 'b' });
    assert.ok('error' in third);
    assert.deepEqual(ptys.spawned[1]?.args, []);
    assert.equal(ptys.spawned[1]?.cwd, '/code/new');
  });

  it('answers with an error when the terminal cannot start, and lists nothing', () => {
    // node-pty's spawn throws this when its spawn-helper cannot run (src/ptyHelper.ts repairs it).
    const spawn = () => {
      throw new Error('posix_spawnp failed.');
    };
    const changes: number[] = [];
    const manager = new TerminalManager({ spawn, max: () => 3, home: '/h', onChange: () => void changes.push(1) });
    const result = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'Orchestrator' });
    assert.ok('error' in result, 'an error, not a terminal');
    assert.equal(result.code, 'failed');
    assert.match(result.error, /Orchestrator/);
    assert.match(result.error, /posix_spawnp failed/);
    assert.deepEqual(manager.list(), []);
    assert.deepEqual(changes, [], 'nothing changed, so nothing to save');
  });

  it('logs a terminal that ended with an error within 2 s of its start, with its command, folder, code and last output; not one that ended with 0, or later', () => {
    const ptys = fakePtys();
    const logged: string[] = [];
    let now = 1_000_000;
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 9, home: '/h', log: (line) => void logged.push(line), now: () => now });
    const ends: Array<[string, Parameters<TerminalManager['open']>[0], number, number, number]> = [
      ['sign in, failed at once', { kind: 'auth', label: 'Sign in' }, 127, EARLY_EXIT_MS - 1, 1],
      ['a new session, ended well at once', { kind: 'claude', cwd: '/code/app', label: 'app' }, 0, 10, 1],
      ['an attach that failed after a while', { kind: 'attach', target: 'aaaaaaa1', label: 'w1' }, 1, EARLY_EXIT_MS, 1],
      ['a new session, failed at once', { kind: 'claude', cwd: '/code/app', label: 'app' }, 2, 0, 2],
    ];
    for (const [what, spec, code, ranMs, count] of ends) {
      manager.open(spec);
      const pty = ptys.spawned.at(-1)!;
      pty.emit('\x1b[31mError:\x1b[0m cannot\r\nconnect\x07');
      now += ranMs;
      pty.exit(code);
      assert.equal(logged.length, count, what);
    }
    assert.match(logged[0]!, /^The terminal for Sign in \(claude auth login, in \/h\) ended with exit code 127 1999 ms after it started\. PATH: .*\. Its last output: Error: cannot connect$/);
    assert.match(logged[1]!, /^The terminal for app \(claude, in \/code\/app\) ended with exit code 2 0 ms after it started\./);
  });

  describe('ended terminals', () => {
    beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'] }));
    afterEach(() => mock.timers.reset());

    const MINUTE = 60_000;
    const open = (manager: TerminalManager, target: string) => {
      const info = manager.open({ kind: 'attach', target, label: target });
      assert.ok(!('error' in info));
      return info;
    };

    it('removes an ended terminal no page shows ten minutes after it ended', () => {
      const ptys = fakePtys();
      let changes = 0;
      const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h', onChange: () => void changes++ });
      open(manager, 'aaaaaaa1');
      ptys.spawned[0]!.exit(0);
      const before = changes;
      mock.timers.tick(10 * MINUTE - 1);
      assert.equal(manager.list().length, 1, 'still listed just before ten minutes');
      mock.timers.tick(1);
      assert.deepEqual(manager.list(), []);
      assert.equal(changes, before + 1, 'the removal is a change');
    });

    it('keeps an ended terminal while a page shows it, and removes it ten minutes after the page lets go', () => {
      const ptys = fakePtys();
      const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
      const info = open(manager, 'aaaaaaa1');
      const socket = fakeSocket();
      manager.connect(info.id, asWs(socket));
      ptys.spawned[0]!.exit(0);
      mock.timers.tick(60 * MINUTE);
      assert.equal(manager.list().length, 1, 'kept while the page has it open');

      socket.emit('close');
      mock.timers.tick(5 * MINUTE);
      const again = fakeSocket();
      manager.connect(info.id, asWs(again));
      mock.timers.tick(60 * MINUTE);
      assert.equal(manager.list().length, 1, 'a page that came back keeps it again');

      again.emit('close');
      mock.timers.tick(10 * MINUTE);
      assert.deepEqual(manager.list(), []);
    });

    it('keeps at most five ended terminals no page shows, and never closes one a page shows', () => {
      const ptys = fakePtys();
      const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 10, home: '/h' });
      const pages = new Map<number, ReturnType<typeof fakeSocket>>();
      for (let n = 1; n <= 8; n++) {
        const info = open(manager, `aaaaaaa${n}`);
        // A page shows the 1st and the 2nd.
        if (n <= 2) {
          const socket = fakeSocket();
          manager.connect(info.id, asWs(socket));
          pages.set(n, socket);
        }
      }
      const targets = () => manager.list().map((t) => (t.target ?? '').slice(-1));
      // Out of the order they opened in: the 3rd ends first, then the two a page shows.
      for (const n of [3, 1, 2, 4, 5, 6, 7, 8]) {
        ptys.spawned[n - 1]!.exit(0);
        mock.timers.tick(1000);
      }
      assert.deepEqual(targets(), ['1', '2', '4', '5', '6', '7', '8'], 'six ended with no page: the 3rd ended first and went');
      assert.equal(pages.get(1)!.closed, false);
      assert.equal(pages.get(2)!.closed, false);

      pages.get(1)!.emit('close');
      assert.deepEqual(targets(), ['2', '4', '5', '6', '7', '8'], 'once its page let go, the 1st is the earliest ended with no page');
    });
  });

  it('keeps an exited terminal listed and ignores its input, and closing kills and disconnects', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 2, home: '/h' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    assert.ok(!('error' in info));
    const socket = fakeSocket();
    manager.connect(info.id, asWs(socket));
    ptys.spawned[0]!.exit(0);
    assert.deepEqual(socket.sent.at(-1), { t: 'x', code: 0 });
    assert.equal(manager.list()[0]?.exited, true);
    socket.emit('message', JSON.stringify({ t: 'i', d: 'ignored' }));
    assert.deepEqual(ptys.spawned[0]!.writes, []);

    const live = manager.open({ kind: 'attach', target: 'aaaaaaa2', label: 'b' });
    assert.ok(!('error' in live));
    const liveSocket = fakeSocket();
    manager.connect(live.id, asWs(liveSocket));
    assert.equal(manager.close(live.id), true);
    assert.equal(ptys.spawned[1]!.killed, true);
    assert.equal(liveSocket.closed, true);
    assert.equal(manager.close('missing'), false);
    assert.equal(manager.connect('missing', asWs(fakeSocket())), false);
  });

  it('drops a page socket that fails instead of throwing, and sends it nothing more', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    assert.ok(!('error' in info));
    const socket = fakeSocket();
    manager.connect(info.id, asWs(socket));
    // ws emits this for a frame over maxPayload or a broken frame; an 'error' nobody listens to throws.
    socket.emit('error', Object.assign(new RangeError('Max payload size exceeded'), { code: 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH' }));
    ptys.spawned[0]!.emit('after');
    assert.deepEqual(socket.sent, []);
  });

  it('disconnects a page more than 1 MiB behind and sends it nothing more, while others keep getting output', () => {
    const ptys = fakePtys();
    const manager = new TerminalManager({ spawn: ptys.spawn, max: () => 3, home: '/h' });
    const info = manager.open({ kind: 'attach', target: 'aaaaaaa1', label: 'a' });
    assert.ok(!('error' in info));
    const slow = fakeSocket();
    const fast = fakeSocket();
    manager.connect(info.id, asWs(slow));
    manager.connect(info.id, asWs(fast));

    slow.bufferedAmount = 1024 * 1024;
    ptys.spawned[0]!.emit('one');
    assert.equal(slow.closed, false, 'exactly 1 MiB queued is still allowed');

    slow.bufferedAmount = 1024 * 1024 + 1;
    ptys.spawned[0]!.emit('two');
    ptys.spawned[0]!.emit('three');
    assert.equal(slow.closed, true);
    assert.equal(slow.closeCode, 1013, 'Try Again Later');
    assert.deepEqual(slow.sent, [{ t: 'o', d: 'one' }]);
    assert.deepEqual(
      fast.sent.map((m) => (m as { d: string }).d),
      ['one', 'two', 'three'],
    );
  });
});

describe('Scrollback', () => {
  it('keeps the last characters up to its limit across chunks', () => {
    const scrollback = new Scrollback(10);
    for (const chunk of ['abc', 'defg', 'hij', 'klmno']) scrollback.push(chunk);
    assert.equal(scrollback.text(), 'fghijklmno');
  });

  it('keeps the end of one chunk longer than its limit', () => {
    const scrollback = new Scrollback(4);
    scrollback.push('ab');
    scrollback.push('0123456789');
    assert.equal(scrollback.text(), '6789');
  });

  it('holds at most its limit and one chunk, however many chunks come in', () => {
    const scrollback = new Scrollback(1000);
    for (let n = 0; n < 20_000; n++) {
      scrollback.push('x'.repeat(1 + (n % 100)));
      assert.ok(scrollback.held < 1000 + 100, `held ${scrollback.held} after ${n + 1} chunks`);
    }
    assert.equal(scrollback.text(), 'x'.repeat(1000));
  });
});
