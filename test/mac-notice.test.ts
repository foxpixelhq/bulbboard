// The Mac app's side of the notification channel (mac/Bulbboard.swift, the "Notice" block): the block is
// compiled as it is, with a main that listens on a socket of this test's own and prints what it was asked
// to post. The server's side (src/appChannel.ts) talks to it here, so the two agree on the shape.
//
// What is and is not covered: the peer check (only your own account is served) is tested by naming another
// uid to the listener, since a test cannot connect as another account; the 0600 mode is checked too. The
// Swift outside the Notice block (UNUserNotificationCenter, the click) is covered by `swiftc -typecheck`
// only, and is looked at by hand on each release. Without swiftc (a Linux developer's machine) this
// whole file is skipped, so a green run there does not include these protocol tests; the gate's CI has swiftc.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NOTICE_PATH, NOTICE_TEXT_MAX, SEND_TIMEOUT_MS, STATUS_LINE, askApp, notificationsOf, parseAnswer, noticeLine, pathForSession, sendToApp } from '../src/appChannel.ts';

const run = promisify(execFile);
const ROOT = path.join(import.meta.dirname, '..');
const swiftc = ['/usr/bin/swiftc', '/usr/local/bin/swiftc'].find((p) => existsSync(p)) ?? null;
const skip = swiftc && process.platform === 'darwin' ? false : 'no swiftc here';

describe('mac app: the notice channel', { skip }, () => {
  let dir = '';
  let binary = '';
  const started: ChildProcess[] = [];

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bbn-'));
    const swift = readFileSync(path.join(ROOT, 'mac', 'Bulbboard.swift'), 'utf8');
    const start = swift.indexOf('// Notice: begin');
    const end = swift.indexOf('// Notice: end');
    assert.ok(start > 0 && end > start, 'mac/Bulbboard.swift has the Notice block');
    // `listen <socket> [other]`: posts nothing, prints each notice it is asked to post; a title "refuse" answers no,
    // "slow" posts after 1.6 s (past the app's wait) and prints whether it would still be posted or is dropped;
    // with `other` the listener serves another uid than ours.
    // `target <path>`: what a click on a notification with that path opens.
    writeFileSync(
      path.join(dir, 'main.swift'),
      `import Foundation\n${swift.slice(start, end)}\n` +
        'let a = CommandLine.arguments\n' +
        'if a[1] == "target" {\n' +
        '  print(noticeTarget(path: a[2]).map { "\\($0)" } ?? "nil")\n' +
        '} else if a[1] == "permission" {\n' +
        '  print(permissionOutcome(rawStatus: Int(a[2])!).rawValue)\n' +
        '} else {\n' +
        '  let uid = a.count > 3 ? getuid() + 1 : getuid()\n' +
        '  let status = ProcessInfo.processInfo.environment["BB_STATUS"] ?? "posted"\n' +
        '  let listener = NoticeListener(path: a[2], uid: uid, status: { done in\n' +
        '    print("STATUS"); fflush(stdout)\n' +
        '    done(status == "denied" ? .denied : status == "undecided" ? .undecided : .posted)\n' +
        '  }) { notice, ticket, done in\n' +
        '    if notice.title == "slow" {\n' +
        '      DispatchQueue.global().asyncAfter(deadline: .now() + 1.6) {\n' +
        '        print(ticket.claim() ? "POSTED slow" : "DROPPED slow"); fflush(stdout)\n' +
        '        done(.posted)\n' +
        '      }\n' +
        '      return\n' +
        '    }\n' +
        '    print("NOTICE \\(notice.title)|\\(notice.message)|\\(notice.path ?? "-")"); fflush(stdout)\n' +
        '    done(notice.title == "refuse" ? .denied : .posted)\n' +
        '  }\n' +
        '  if let problem = listener.start() { print("PROBLEM \\(problem)"); exit(1) }\n' +
        '  print("LISTENING"); fflush(stdout)\n' +
        '  dispatchMain()\n' +
        '}\n',
    );
    binary = path.join(dir, 'notice');
    const tmp = path.join(dir, 'swift-tmp');
    mkdirSync(tmp);
    await run(swiftc!, ['-o', binary, path.join(dir, 'main.swift')], { timeout: 180_000, env: { ...process.env, TMPDIR: tmp } });
  });

  after(() => {
    for (const child of started) child.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  });

  /** Starts the listener; resolves with it, once it said LISTENING (or PROBLEM, which is returned as text). */
  async function listen(socket: string, other = false, status = 'posted'): Promise<{ child: ChildProcess; lines: string[]; first: string; seen: (match: string | RegExp, ms?: number) => Promise<void> }> {
    const child = spawn(binary, ['listen', socket, ...(other ? ['other'] : [])], { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, BB_STATUS: status } });
    started.push(child);
    const lines: string[] = [];
    const waiting: Array<() => void> = [];
    let buffer = '';
    const first = await new Promise<string>((resolve) => {
      let said = false;
      child.stdout!.setEncoding('utf8');
      child.stdout!.on('data', (chunk: string) => {
        buffer += chunk;
        const parts = buffer.split('\n');
        buffer = parts.pop() ?? '';
        for (const line of parts) {
          if (!said) {
            said = true;
            resolve(line);
          } else {
            lines.push(line);
            for (const wake of waiting.splice(0)) wake();
          }
        }
      });
      // Once its output is all read ('close'), not when it exits: on a busy Mac 'exit' came before the line an app says
      // as it leaves ("PROBLEM … is not ours"), and the test read EXIT.
      child.on('close', () => resolve('EXIT'));
    });
    /** Resolves once a line matching `match` has been printed (by a request answered meanwhile, or earlier). No sleeping. */
    const seen = (match: string | RegExp, ms = 10_000) =>
      new Promise<void>((resolve, reject) => {
        const has = () => lines.some((l) => (typeof match === 'string' ? l === match : match.test(l)));
        const timer = setTimeout(() => reject(new Error(`no line ${match} in ${JSON.stringify(lines)}`)), ms);
        const check = () => (has() ? (clearTimeout(timer), resolve()) : void waiting.push(check));
        check();
      });
    return { child, lines, first, seen };
  }

  /** One request line sent raw; resolves with the answer line, or '' when the app closed without one. */
  const ask = (socket: string, raw: string): Promise<string> =>
    new Promise((resolve) => {
      let answer = '';
      const client = connect(socket);
      client.setEncoding('utf8');
      client.on('connect', () => client.write(raw));
      client.on('data', (chunk: string) => (answer += chunk));
      client.on('close', () => resolve(answer.trim()));
      client.on('error', () => resolve('error'));
    });

  const sock = (name: string) => path.join(dir, `${name}.sock`);
  /**
   * Everything sent before has reached the listener's output: a valid request is sent after it and its line
   * awaited. The lines are one pipe in order, so a notice that was going to post is there before the marker.
   */
  let markers = 0;
  const flush = async (socket: string, app: { seen: (m: string) => Promise<void> }) => {
    const title = `marker-${++markers}`;
    assert.equal(await ask(socket, `{"v":1,"title":"${title}","message":"m"}\n`), 'ok');
    await app.seen(`NOTICE ${title}|m|-`);
  };

  it('posts a notice in our shape, with its path, and answers ok; the server’s own line is accepted', async () => {
    const socket = sock('ok');
    const app = await listen(socket);
    assert.equal(app.first, 'LISTENING');
    assert.equal(await ask(socket, '{"v":1,"title":"ada is waiting for you","message":"storefront","path":"/?app=open:b2c3d4e5"}\n'), 'ok');
    // The line the server builds, through the server's own client.
    const line = noticeLine({ title: 'Béla finished', message: '~/code/it', path: pathForSession({ orchestrator: false, id: 'b2c3d4e5' }) });
    assert.equal(await sendToApp(socket, line), true);
    assert.equal(await sendToApp(socket, noticeLine({ title: 'refuse', message: 'm' })), false, 'the app said no: the server falls back');
    assert.equal(await askApp(socket, noticeLine({ title: 'refuse', message: 'm' })), 'denied', 'and says why, in the word the server knows');
    await flush(socket, app);
    assert.deepEqual(app.lines.slice(0, 3), [
      'NOTICE ada is waiting for you|storefront|/?app=open:b2c3d4e5',
      'NOTICE Béla finished|~/code/it|/?app=open:b2c3d4e5',
      'NOTICE refuse|m|-',
    ]);
    assert.equal(statSync(socket).mode & 0o777, 0o600, 'only your account may connect');
  });

  it('accepts nothing but its shape: other keys, other versions, URLs, paths outside the page, long text, no line', async () => {
    const socket = sock('strict');
    const app = await listen(socket);
    const long = 'x'.repeat(NOTICE_TEXT_MAX + 1);
    const refused = [
      'not json\n',
      '[]\n',
      '{"v":1,"title":"a","message":"b","url":"http://evil.example/"}\n',
      '{"v":1,"title":"a","message":"b","open":"/etc/passwd"}\n',
      '{"v":2,"title":"a","message":"b"}\n',
      '{"v":true,"title":"a","message":"b"}\n',
      // The status request is exactly {"v":2,"ask":"notifications"}: nothing else counts as one.
      '{"v":1,"ask":"notifications"}\n',
      '{"v":true,"ask":"notifications"}\n',
      '{"v":2,"ask":"anything"}\n',
      '{"v":2,"ask":"notifications","title":"a","message":"b"}\n',
      '{"v":2}\n',
      '{"title":"a","message":"b"}\n',
      '{"v":1,"title":"","message":"b"}\n',
      '{"v":1,"title":1,"message":"b"}\n',
      '{"v":1,"title":"a","message":null}\n',
      `{"v":1,"title":"${long}","message":"b"}\n`,
      `{"v":1,"title":"a","message":"${long}"}\n`,
      '{"v":1,"title":"a","message":"b","path":"https://evil.example/"}\n',
      '{"v":1,"title":"a","message":"b","path":"//evil.example/"}\n',
      '{"v":1,"title":"a","message":"b","path":"/?app=open:../../etc"}\n',
      '{"v":1,"title":"a","message":"b","path":"/?app=open:a&x=1"}\n',
      '{"v":1,"title":"a","message":"b","path":"/?app=restart"}\n',
      '{"v":1,"title":"a","message":"b","path":"/other"}\n',
      '{"v":1,"title":"a","message":"b","path":"file:///etc/passwd"}\n',
      '{"v":1,"title":"a","message":"b","path":7}\n',
      // A final newline in the path: ICU's $ would let it through, the server's pattern does not (\z).
      '{"v":1,"title":"a","message":"b","path":"/\\n"}\n',
      '{"v":1,"title":"a","message":"b","path":"/?app=inbox\\n"}\n',
      `{"v":1,"title":"a","message":"b","path":"/?app=open:${'z'.repeat(81)}"}\n`,
      `${' '.repeat(5000)}{"v":1,"title":"a","message":"b"}\n`,
    ];
    for (const raw of refused) assert.equal(await ask(socket, raw), 'no invalid', raw.slice(0, 80));
    assert.equal(await ask(socket, ''), 'no invalid', 'a client that sends nothing is answered no, not left hanging');
    await flush(socket, app);
    assert.deepEqual(app.lines, [`NOTICE marker-${markers}|m|-`], 'nothing but the marker reached the notification centre');
    // One line is read; what follows it is not a second request.
    assert.equal(await ask(socket, '{"v":1,"title":"a","message":"b"}\n{"v":1,"title":"c","message":"d"}\n'), 'ok');
    await flush(socket, app);
    assert.deepEqual(app.lines.slice(1), ['NOTICE a|b|-', `NOTICE marker-${markers}|m|-`]);
  });

  it('answers a status request with where macOS stands, in the words of a notice, and posts nothing', async () => {
    for (const [status, expected] of [['posted', 'allowed'], ['denied', 'denied'], ['undecided', 'undecided']] as const) {
      // A short name: the socket's whole path must fit a sockaddr_un, and a run's temp folder may already be long.
      const socket = sock(`s-${status.slice(0, 2)}`);
      const app = await listen(socket, false, status);
      assert.equal(app.first, 'LISTENING', status);
      assert.equal(await ask(socket, STATUS_LINE), status === 'posted' ? 'ok' : `no ${status}`, status);
      assert.equal(notificationsOf(await askApp(socket, STATUS_LINE)), expected, 'the server reads the same word');
      assert.deepEqual(app.lines, ['STATUS', 'STATUS'], `${status}: asked twice, and nothing was posted`);
    }
    // What macOS says (UNAuthorizationStatus.rawValue: 0 notDetermined, 1 denied, 2 authorized, 3 provisional, 4 ephemeral) and what
    // the app answers: every status is named, and one this build does not know is `late`, which the server reads as unknown, never denied.
    for (const [raw, outcome, state] of [
      [0, 'undecided', 'undecided'], [1, 'denied', 'denied'], [2, 'posted', 'allowed'], [3, 'posted', 'allowed'], [4, 'posted', 'allowed'],
      [5, 'late', 'unknown'], [99, 'late', 'unknown'], [-1, 'late', 'unknown'],
    ] as const) {
      assert.equal((await run(binary, ['permission', String(raw)])).stdout.trim(), outcome, `status ${raw}`);
      assert.equal(notificationsOf(parseAnswer(outcome === 'posted' ? 'ok' : `no ${outcome}`)), state, `status ${raw}: what the server shows`);
    }
  });

  it('opens what the path names, and the same paths pass in the server and in the app', async () => {
    const paths = [
      '/', '/?app=orchestrator', '/?app=inbox', '/?app=open:b2c3d4e5', '/?app=open:a_B-9', `/?app=open:${'a'.repeat(80)}`,
      '/?app=restart', '/?app=open:', '/?app=open:a/b', '/\n', '/?app=inbox\n', '/?app=open:b2c3d4e5\n', '/?app=inbox&x=1', '//x', '/x', 'http://127.0.0.1:4747/', '', '/?app=open:' + 'a'.repeat(81),
    ];
    const expect: Record<string, string> = { '/': 'window', '/?app=orchestrator': 'orchestrator', '/?app=inbox': 'inbox', '/?app=open:b2c3d4e5': 'session("b2c3d4e5")' };
    for (const p of paths) {
      const target = (await run(binary, ['target', p])).stdout.trim();
      assert.equal(target !== 'nil', NOTICE_PATH.test(p), `server and app agree on ${JSON.stringify(p)}`);
      if (expect[p]) assert.equal(target, expect[p], p);
    }
  });

  it('answers no after one second and never posts a notice it answered no to: the server waits longer, so it is shown once', async () => {
    const swift = readFileSync(path.join(ROOT, 'mac', 'Bulbboard.swift'), 'utf8');
    const answerSeconds = Number(/let noticeAnswerSeconds = ([0-9.]+)/.exec(swift)?.[1]);
    assert.ok(answerSeconds > 0 && answerSeconds * 1000 * 2 < SEND_TIMEOUT_MS, 'the app gives up well before the server does');
    const socket = sock('slow');
    const app = await listen(socket);
    const started = Date.now();
    assert.equal(await ask(socket, '{"v":1,"title":"slow","message":"m"}\n'), 'no late');
    assert.ok(Date.now() - started < SEND_TIMEOUT_MS, 'the no came while the server still waited');
    // The post finishes after 1.6 s: it must find its notice dropped, or the server's osascript would show a second one.
    await app.seen('DROPPED slow');
    assert.ok(!app.lines.includes('POSTED slow'));
  });

  it('serves only its own account: a request from another uid is closed without a reply and posts nothing', async () => {
    const socket = sock('uid');
    const app = await listen(socket, true);
    // Closed without a reply; the client may see a reset instead of a clean close, as the request was left unread.
    assert.ok(['', 'error'].includes(await ask(socket, '{"v":1,"title":"a","message":"b"}\n')));
    assert.equal(await sendToApp(socket, noticeLine({ title: 'a', message: 'b' }), 500), false);
    assert.deepEqual(app.lines, []);
  });

  it('is left alone by a second app, and replaces a socket file that nobody listens on', async () => {
    const socket = sock('twice');
    const first = await listen(socket);
    assert.equal(first.first, 'LISTENING');
    const second = await listen(socket);
    assert.match(second.first, /^PROBLEM another Bulbboard app already listens/);
    assert.equal(await ask(socket, '{"v":1,"title":"a","message":"b"}\n'), 'ok', 'the first one still answers');

    first.child.kill('SIGKILL'); // killed: its socket file stays
    await new Promise((resolve) => first.child.on('exit', resolve));
    assert.ok(existsSync(socket), 'a killed app leaves its file');
    assert.equal(await sendToApp(socket, noticeLine({ title: 'a', message: 'b' }), 500), false, 'nobody behind it: the server falls back at once');
    const again = await listen(socket);
    assert.equal(again.first, 'LISTENING');

    // A file that is not a socket is not ours to remove.
    const plain = sock('plain');
    writeFileSync(plain, 'mine');
    const refused = await listen(plain);
    assert.match(refused.first, /^PROBLEM .* is not ours$/);
    assert.equal(readFileSync(plain, 'utf8'), 'mine');
  });
});
