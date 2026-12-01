// Notifications through the Mac app (src/appChannel.ts, src/platform/darwin.ts): the app channel when the
// app takes the notice, osascript when it does not, and what a click opens. The app itself is tested in
// test/mac-notice.test.ts; here it is a fake, and no test shows a real notification.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type Server, createServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ActionContext } from '../src/actions/context.ts';
import { settingActions } from '../src/actions/settings.ts';
import { APP_SOCKET, INBOX_PATH, NOTICE_PATH, NOTICE_TEXT_MAX, STATUS_LINE, appSocketPath, noticeLine, notificationsOf, pathForSession, askApp, parseAnswer, seenAfter, sendToApp, type AppAnswer, type AppNotifications, type NotificationsSeen } from '../src/appChannel.ts';
import { type HealthTile, appNotificationsTile } from '../src/healthTile.ts';
import { ActivityWatch, DeclinedNote, type Watched, appStateChanged, showNotification, watchedOf } from '../src/notify.ts';
import { APP_DENIED, HELP_APP, HELP_DECLINED, HELP_SCRIPT, darwinPlatform } from '../src/platform/darwin.ts';
import { linuxPlatform } from '../src/platform/linux.ts';
import { unsupportedPlatform } from '../src/platform/unsupported.ts';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { healthCount, healthTiles } from '../public/health.js';
import { startBulbboard } from './helpers.ts';
import { fakeMachine } from './platform-helpers.ts';

/** The app, as the server meets it: records each request line and answers as `answer` says. */
function fakeApp(answer: string) {
  const dir = mkdtempSync(path.join(tmpdir(), 'bbc-'));
  return { ...fakeAppAt(path.join(dir, 'a.sock'), answer), dir };
}

function fakeAppAt(socket: string, answer = 'ok') {
  const dir = path.dirname(socket);
  const lines: string[] = [];
  const server: Server = createServer((client) => {
    client.setEncoding('utf8');
    client.on('data', (chunk: string) => {
      lines.push(chunk);
      if (answer === 'hangup') client.destroy();
      else if (answer !== 'silent') client.end(`${answer}\n`);
    });
  });
  const ready = new Promise<void>((resolve) => server.listen(socket, resolve));
  return { socket, lines, ready, close: () => new Promise<void>((resolve) => server.close(() => (rmSync(dir, { recursive: true, force: true }), resolve()))) };
}

describe('the request line', () => {
  it('is the shape the app accepts, with a page path only when it is one', () => {
    assert.equal(noticeLine({ title: 'ada is waiting for you', message: 'storefront', path: '/?app=open:b2c3d4e5' }), '{"v":1,"title":"ada is waiting for you","message":"storefront","path":"/?app=open:b2c3d4e5"}\n');
    assert.equal(noticeLine({ title: 't', message: 'm' }), '{"v":1,"title":"t","message":"m"}\n');
    for (const bad of ['https://evil.example/', '//evil.example', '/?app=restart', '/etc/passwd', '/?app=open:a b']) {
      assert.equal(noticeLine({ title: 't', message: 'm', path: bad }), '{"v":1,"title":"t","message":"m"}\n', `${bad} is not carried`);
    }
  });

  it('cuts text the app would refuse, and keeps one line per notice whatever the text holds', () => {
    const long = noticeLine({ title: 'x'.repeat(1000), message: 'm' });
    const parsed = JSON.parse(long) as { title: string };
    assert.equal(parsed.title.length, NOTICE_TEXT_MAX);
    assert.ok(parsed.title.endsWith('…'));
    const tricky = noticeLine({ title: 'a\nb', message: '{"v":1}' });
    assert.equal(tricky.split('\n').length, 2, 'a line break in the text is escaped, so it stays one request');
  });

  it('names the view a session leads to: its terminal, the orchestrator, or Calls for you', () => {
    assert.equal(pathForSession({ orchestrator: false, id: 'b2c3d4e5' }), '/?app=open:b2c3d4e5');
    assert.equal(pathForSession({ orchestrator: true, id: 'b2c3d4e5' }), '/?app=orchestrator');
    assert.equal(pathForSession({ orchestrator: false, id: null }), INBOX_PATH);
    assert.equal(pathForSession({ orchestrator: false, id: '../../x' }), INBOX_PATH, 'an id that is not one is not put into a path');
    for (const p of ['/?app=open:b2c3d4e5', '/?app=orchestrator', INBOX_PATH]) assert.match(p, NOTICE_PATH);
  });

  it('lives in the data folder', () => {
    assert.equal(appSocketPath({ BULBBOARD_HOME: '/tmp/x' }), path.join('/tmp/x', APP_SOCKET));
  });
});

describe('sendToApp', () => {
  it('is true only when the app answers ok', async () => {
    const app = fakeApp('ok');
    await app.ready;
    try {
      assert.equal(await sendToApp(app.socket, 'line\n'), true);
      assert.deepEqual(app.lines, ['line\n']);
    } finally {
      await app.close();
    }
  });

  it('is false when the app says no, hangs up, stays silent, or is not there', async () => {
    for (const answer of ['no', 'hangup', 'silent'] as const) {
      const app = fakeApp(answer);
      await app.ready;
      try {
        assert.equal(await sendToApp(app.socket, 'line\n', 200), false, answer);
      } finally {
        await app.close();
      }
    }
    assert.equal(await sendToApp(path.join(tmpdir(), 'bbc-nobody-here.sock'), 'line\n', 200), false, 'no socket: the server falls back at once');
  });
});

describe('Health: where the Mac app’s notifications stand (Platform.appNotifications, appNotificationsTile)', () => {
  const NOBODY = path.join(tmpdir(), 'bbc-nobody-here.sock');
  /** The Mac platform asking the app on `socket`, as the server does. */
  const sourceAt = (socket: string) => darwinPlatform({ ...fakeMachine().deps, appNotice: (line) => askApp(socket, line, 200) }).appNotifications!;
  /** What Health draws for a tile: its tiles, and the count the Health lamp in the rail shows (healthCount, the one the page uses). */
  const health = (appNotifications: HealthTile | null) => {
    const state = { mcp: [], checkup: null, sources: {}, settings: { restartNeeded: [] }, warnings: [], appNotifications };
    const tiles = healthTiles(state, { tilde: (p: string) => p, setup: [], untrusted: [] });
    return { tiles, count: healthCount(tiles) };
  };

  // One table of the states. `polls` are what the app does at each poll: a string is its answer to the status request, null is no
  // app running; `state` and `tile` are what Health holds and shows after the last. Only a denial while the app runs is a tile.
  const ROWS: Array<{ name: string; polls: Array<string | null>; state: AppNotifications; tile: boolean }> = [
    { name: 'no app running', polls: [null], state: 'none', tile: false },
    { name: 'no answer in time', polls: ['silent'], state: 'none', tile: false },
    { name: 'an old app that answers a bare no', polls: ['no'], state: 'unknown', tile: false },
    { name: 'an old app that does not know version 2', polls: ['no invalid'], state: 'unknown', tile: false },
    { name: 'undecided', polls: ['no undecided'], state: 'undecided', tile: false },
    { name: 'denied', polls: ['no denied'], state: 'denied', tile: true },
    { name: 'allowed', polls: ['ok'], state: 'allowed', tile: false },
    { name: 'denied, then allowed in System Settings', polls: ['no denied', 'ok'], state: 'allowed', tile: false },
    { name: 'app closed after a denial', polls: ['no denied', null], state: 'none', tile: false },
    { name: 'one late answer after a denial keeps the tile for that poll', polls: ['no denied', 'no late'], state: 'denied', tile: true },
    { name: 'two late answers in a row do not', polls: ['no denied', 'no late', 'no late'], state: 'unknown', tile: false },
    { name: 'a late answer, a denial, and a late answer again: the hold starts anew', polls: ['no denied', 'no late', 'no denied', 'no late'], state: 'denied', tile: true },
    { name: 'a late answer without a denial before it shows nothing', polls: ['ok', 'no late'], state: 'unknown', tile: false },
  ];

  it('is a tile only for a denial while the app runs, and the Health lamp counts it', async () => {
    const quiet = health(null);
    assert.equal(quiet.count.n, 0);
    for (const row of ROWS) {
      let seen: NotificationsSeen | null = null;
      for (const poll of row.polls) {
        const app = poll === null ? null : fakeApp(poll);
        await app?.ready;
        try {
          seen = seenAfter(seen, await sourceAt(app ? app.socket : NOBODY).ask());
          if (app) assert.deepEqual(app.lines, [STATUS_LINE], `${row.name}: the status request, not a notice`);
        } finally {
          await app?.close();
        }
      }
      assert.equal(seen!.state, row.state, row.name);
      const tile = appNotificationsTile(seen!.state, sourceAt(NOBODY).denied);
      const shown = health(tile);
      assert.equal(tile !== null, row.tile, `${row.name}: the tile`);
      assert.equal(shown.tiles.length, row.tile ? 1 : 0, `${row.name}: Health draws it`);
      assert.equal(shown.count.n, quiet.count.n + (row.tile ? 1 : 0), `${row.name}: the lamp counts it`);
      if (tile) {
        assert.deepEqual(tile.action, { label: 'Open Notifications', name: 'access.openNotifications' }, 'the tile warns with an action');
        assert.equal(tile.tone, 'warn');
        assert.equal(tile.cause, APP_DENIED, 'the words Settings says too');
        assert.equal(tile.fix, HELP_DECLINED.denied);
        assert.deepEqual(shown.tiles[0].action, tile.action, 'the page draws the same button');
      }
    }
  });

  it('is asked only where there is an app: the Mac platform with its channel, nothing elsewhere', () => {
    assert.equal(sourceAt(NOBODY).denied.cause, APP_DENIED);
    assert.equal(darwinPlatform(fakeMachine().deps).appNotifications, null, 'no channel to an app');
    assert.equal(linuxPlatform(fakeMachine().deps).appNotifications, null);
    assert.equal(unsupportedPlatform('freebsd').appNotifications, null);
  });

  it('reads a notice’s answer the same way: an older app’s refusal is unknown, never denied', () => {
    for (const [answer, expected] of [[true, 'allowed'], [false, 'none'], ['denied', 'denied'], ['undecided', 'undecided'], ['refused', 'unknown'], ['invalid', 'unknown'], ['failed', 'unknown'], ['late', 'unknown']] as const) {
      assert.equal(notificationsOf(answer), expected, String(answer));
    }
  });
});

describe('the real server asks the app (src/main.ts, the appNotifications poller)', () => {
  it('serves the tile while the app answers no denied and drops it once the app is closed', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS only: the Mac app has a socket there' }, async () => {
    const TOKEN = 'test-token-0123456789';
    // A short folder: the socket's path must fit a sockaddr_un (103 characters).
    const home = mkdtempSync(path.join(tmpdir(), 'bbs-'));
    const state = async (port: number) => (await (await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { authorization: `Bearer ${TOKEN}` } })).json()) as { appNotifications: { action: { name: string } } | null };
    /** Reads the state until `done` holds of the tile: the poller asks every few seconds, so the answer is awaited, never slept for. */
    const until = async (port: number, done: (tile: unknown) => boolean, what: string) => {
      for (let tries = 0; tries < 800; tries++) {
        if (done((await state(port)).appNotifications)) return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`never happened: ${what}`);
    };
    // Its own app, not fakeAppAt: that one removes the folder it lives in when it closes, and the server lives in this one.
    const lines: string[] = [];
    const app = createServer((client) => {
      client.setEncoding('utf8');
      client.on('data', (chunk: string) => {
        lines.push(chunk);
        client.end('no denied\n');
      });
    });
    await new Promise<void>((resolve) => app.listen(path.join(home, 'app.sock'), resolve));
    const started: Array<{ stop: () => Promise<void> }> = [];
    try {
      const running = await startBulbboard({ PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: home, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: home });
      started.push(running);
      await until(running.port, (tile) => tile !== null, 'the tile is in the state');
      assert.equal((await state(running.port)).appNotifications?.action.name, 'access.openNotifications');
      assert.ok(lines.length > 0 && lines.every((l) => l === STATUS_LINE), 'the server asked the status request and sent no notice');
      // The app is closed after the denial: the next poll finds nobody behind the socket and the state drops the tile.
      await new Promise<void>((resolve) => app.close(() => resolve()));
      await until(running.port, (tile) => tile === null, 'the tile is gone after the app closed');
    } finally {
      // On every path: a server or a fake app left running keeps the test process alive after a failure.
      for (const server of started) await server.stop();
      if (app.listening) await new Promise<void>((resolve) => app.close(() => resolve()));
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('askApp', () => {
  it('says why the app did not post: the word after "no", and a plain refusal for one it does not know', async () => {
    for (const [answer, expected] of [
      ['ok', true],
      ['no denied', 'denied'],
      ['no undecided', 'undecided'],
      ['no invalid', 'invalid'],
      ['no failed', 'failed'],
      ['no late', 'late'],
      ['no', 'refused'],
      ['no because', 'refused'],
      ['nothing', false],
      ['banana', false],
    ] as const) {
      const app = fakeApp(answer);
      await app.ready;
      try {
        assert.equal(await askApp(app.socket, 'line\n', 200), expected, answer);
        assert.equal(await sendToApp(app.socket, 'line\n', 200), expected === true, `${answer}: sendToApp is only true for ok`);
      } finally {
        await app.close();
      }
    }
    for (const answer of ['hangup', 'silent']) {
      const app = fakeApp(answer);
      await app.ready;
      try {
        assert.equal(await askApp(app.socket, 'line\n', 200), false, answer);
      } finally {
        await app.close();
      }
    }
  });

  it('reads an answer line the same way whatever its spacing', () => {
    assert.equal(parseAnswer('no denied\n'), 'denied');
    assert.equal(parseAnswer('  ok  '), true);
    assert.equal(parseAnswer(''), false);
  });
});

const MAC = (appNotice?: (line: string) => Promise<AppAnswer>) => {
  const machine = fakeMachine();
  return { ...machine, platform: darwinPlatform({ ...machine.deps, ...(appNotice ? { appNotice } : {}) }) };
};

describe('notifications on macOS: the app when it takes them, osascript when it does not', () => {
  it('app present: only the app channel is used, with the page path of the session, and osascript is not started', async () => {
    const lines: string[] = [];
    const { platform, recorded } = MAC(async (line) => (lines.push(line), true));
    const sent = await platform.notify({ title: 'ada is waiting for you', message: 'storefront', path: '/?app=open:b2c3d4e5' });
    assert.deepEqual(sent, { sent: true, help: HELP_APP });
    assert.deepEqual(lines.map((l) => JSON.parse(l)), [{ v: 1, title: 'ada is waiting for you', message: 'storefront', path: '/?app=open:b2c3d4e5' }]);
    assert.deepEqual(recorded.argv, [], 'no osascript: a click would open Script Editor');
    assert.deepEqual(recorded.notifyEnv, []);
  });

  it('app absent (no app, not running, or it said no): osascript as before, text in the environment only', async () => {
    for (const appNotice of [undefined, async () => false]) {
      const { platform, recorded } = MAC(appNotice);
      const sent = await platform.notify({ title: 'ada is waiting for you', message: '~/code/it', path: '/?app=open:b2c3d4e5' });
      assert.deepEqual(sent, { sent: true });
      assert.deepEqual(recorded.argv[0]!.slice(0, 3), ['/usr/bin/osascript', '-l', 'JavaScript']);
      assert.ok(!recorded.argv[0]!.join(' ').includes('ada is waiting'), 'the text is not in the arguments');
      assert.equal(recorded.notifyEnv[0]!.BULBBOARD_NOTICE_TITLE, 'ada is waiting for you');
    }
  });

  it('app running but declined (denied, undecided, ...): osascript, and the reason with what to do, not only "nothing showed"', async () => {
    for (const why of ['denied', 'undecided', 'invalid', 'failed', 'late', 'refused'] as const) {
      const { platform, recorded } = MAC(async () => why);
      const sent = await platform.notify({ title: 'ada: Calling (waiting for you)', message: 'storefront' });
      assert.deepEqual(sent, { sent: true, help: HELP_DECLINED[why], declined: why }, why);
      assert.equal(recorded.argv.length, 1, `${why}: it went out through osascript`);
      assert.match(HELP_DECLINED[why], /came from Script Editor, with its icon and not Bulbboard's/, why);
    }
    assert.match(HELP_DECLINED.denied, /Allow Bulbboard in System Settings › Notifications/);
    assert.match(HELP_DECLINED.undecided, /answer the question/);
  });

  it('says in Settings that a click opens Script Editor without the app, and that the app fixes it', () => {
    const { platform } = MAC();
    assert.equal(platform.notifyHelp, HELP_SCRIPT);
    assert.match(platform.notifyHelp, /allow notifications for Script Editor/);
    assert.match(platform.notifyHelp, /a click on one opens Script Editor/);
    assert.match(platform.notifyHelp, /show its icon and not Bulbboard's/);
    assert.match(platform.notifyHelp, /Mac app fixes that \(run bulbboard app, then open it\)/);
    assert.match(HELP_APP, /allow notifications for Bulbboard/);
  });

  it('the test notification names the way it went: the app’s help when the app posted it, Script Editor’s when not', async () => {
    const answerOf = async (appNotice?: (line: string) => Promise<AppAnswer>) => {
      const { platform } = MAC(appNotice);
      const result = await settingActions({ platform } as unknown as ActionContext)['notify.test']!.run({}, { kind: 'page' } as never);
      return (result.body as { message: string }).message;
    };
    assert.equal(await answerOf(async () => true), `Sent. ${HELP_APP}`);
    assert.equal(await answerOf(), `Sent. ${HELP_SCRIPT}`);
    assert.equal(await answerOf(async () => 'denied'), `Sent. ${HELP_DECLINED.denied}`, 'the app ran and said no: the test says why it came from Script Editor');
  });
});

describe('the test notification’s own words', () => {
  it('say that a session is calling (waiting for you), the telephone word with the plain ones beside it', async () => {
    const notices: Array<{ title: string; message: string }> = [];
    const platform = { notify: async (n: { title: string; message: string }) => (notices.push(n), { sent: true as const }), notifyHelp: '' };
    await settingActions({ platform } as unknown as ActionContext)['notify.test']!.run({}, { kind: 'page' } as never);
    assert.equal(notices.length, 1);
    assert.match(notices[0]!.message, /a session is calling \(waiting for you\)/);
  });
});

describe('the log line for a notice the app declined', () => {
  it('says it once per reason, again when the reason changes or after the app posted one, and never for a notice that went well', () => {
    const note = new DeclinedNote();
    assert.equal(note.line({ sent: true, help: HELP_APP }), null);
    assert.equal(note.line({ sent: true }), null, 'the app is not running: that is not a decline');
    const first = note.line({ sent: true, help: HELP_DECLINED.denied, declined: 'denied' });
    assert.match(first!, /did not post one \(denied\).*Script Editor, with its icon/);
    assert.equal(note.line({ sent: true, help: HELP_DECLINED.denied, declined: 'denied' }), null, 'not for every notice');
    assert.match(note.line({ sent: true, help: HELP_DECLINED.undecided, declined: 'undecided' })!, /\(undecided\)/);
    assert.equal(note.line({ sent: true, help: HELP_APP }), null, 'posted by the app');
    assert.match(note.line({ sent: true, help: HELP_DECLINED.undecided, declined: 'undecided' })!, /\(undecided\)/, 'after one that went well it says so again');
    assert.equal(note.line({ sent: false, why: 'x' }), null);
  });

  it('is also when Health reads the app’s state again: at once for a notice it declined, not for one that went well or went out without it', () => {
    assert.equal(appStateChanged({ sent: true, help: HELP_DECLINED.denied, declined: 'denied' }), true);
    assert.equal(appStateChanged({ sent: true, help: HELP_DECLINED.undecided, declined: 'undecided' }), true);
    assert.equal(appStateChanged({ sent: true, help: HELP_APP }), false, 'posted by the app');
    assert.equal(appStateChanged({ sent: true }), false, 'no app');
    assert.equal(appStateChanged({ sent: false, why: 'x' }), false);
  });
});

describe('a test that passes its own exec', () => {
  it('never reaches a running Mac app through the real socket', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'bbh-'));
    const before = process.env.BULBBOARD_HOME;
    process.env.BULBBOARD_HOME = dir;
    const app = fakeAppAt(appSocketPath(process.env));
    await app.ready;
    try {
      const execs: string[] = [];
      const sent = await showNotification({ title: 't', message: 'm' }, (file) => void execs.push(file), 'darwin');
      assert.deepEqual(sent, { sent: true });
      assert.deepEqual(execs, ['/usr/bin/osascript']);
      assert.deepEqual(app.lines, [], 'the app listening in the data folder was not asked');
    } finally {
      await app.close();
      if (before === undefined) delete process.env.BULBBOARD_HOME;
      else process.env.BULBBOARD_HOME = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('watchedOf: the view a click on a session’s notification opens', () => {
  const base = { sessionId: 's1', id: 'b2c3d4e5', kind: 'background' as const, activity: 'waiting' as const, live: true, fresh: false };

  it('is its terminal for a background session, the orchestrator for the orchestrator, Calls for you for a session of another terminal', () => {
    const names = { orchestrator: false, name: 'worker', where: 'api' };
    assert.equal(watchedOf(base, names).path, '/?app=open:b2c3d4e5');
    assert.equal(watchedOf(base, { ...names, orchestrator: true }).path, '/?app=orchestrator');
    assert.equal(watchedOf({ ...base, kind: 'interactive' }, names).path, '/?app=inbox', 'an id it has for another reason is not a terminal to attach');
    assert.equal(watchedOf({ ...base, id: null }, names).path, '/?app=inbox');
    assert.deepEqual(watchedOf(base, names), { sessionId: 's1', name: 'worker', kind: 'background', activity: 'waiting', live: true, fresh: false, where: 'api', path: '/?app=open:b2c3d4e5' });
  });
});

describe('ActivityWatch carries the view a click opens', () => {
  const session = (extra: Partial<Watched>): Watched => ({ sessionId: 's1', name: 'worker', kind: 'background', activity: 'busy', live: true, fresh: false, where: 'api', path: '/?app=open:b2c3d4e5', ...extra });

  it('a session that starts waiting leads to its terminal, one that finished too', () => {
    const watch = new ActivityWatch();
    watch.changes([session({}), session({ sessionId: 's2', name: 'other', path: '/?app=inbox' })], 'all');
    const notices = watch.changes([session({ activity: 'waiting' }), session({ sessionId: 's2', name: 'other', path: '/?app=inbox', activity: 'waiting' })], 'all');
    assert.deepEqual(
      notices.map((n) => [n.title, n.path]),
      [['worker: Calling (waiting for you)', '/?app=open:b2c3d4e5'], ['other: Calling (waiting for you)', '/?app=inbox']],
    );
    watch.changes([session({ activity: 'busy' })], 'all');
    watch.changes([session({ activity: 'idle' })], 'all');
    assert.deepEqual(watch.changes([session({ activity: 'idle' })], 'all').map((n) => [n.title, n.path]), [['worker finished', '/?app=open:b2c3d4e5']]);
  });
});
