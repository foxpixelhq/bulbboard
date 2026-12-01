// A notification's text is yours (session names, folders), and ps shows every account the arguments of
// every process. So it goes to osascript through the environment, which macOS shows only to you.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { NOTICE_LOG, NOTIFY_ENV, READ_NOTICE, TEST_HOME_ENV, isTestHome, showNotification, testHomeDeps } from '../src/notify.ts';
import { scratch, startBulbboard, waitFor } from './helpers.ts';

// Non-ASCII title on purpose: it must never reach the command line either.
const notice = { title: 'żółw "x" is waiting for you', message: "~/code/it's $(id) & `ls`" };

describe('showNotification', () => {
  it('passes the text in the environment, never in the arguments or the script', async () => {
    const calls: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }> = [];
    await showNotification(notice, (file, args, options) => calls.push({ file, args, env: options.env }), 'darwin');
    assert.equal(calls.length, 1);
    const [call] = calls;
    assert.equal(call!.file, '/usr/bin/osascript');
    for (const arg of call!.args) {
      assert.ok(!arg.includes('żółw') && !arg.includes('code'), `no notice text in argv: ${arg}`);
    }
    assert.equal(call!.env[NOTIFY_ENV.title], notice.title);
    assert.equal(call!.env[NOTIFY_ENV.message], notice.message);
    assert.equal(call!.env.PATH, process.env.PATH, 'the rest of the environment is kept');
  });

  // Linux has its own (notify-send, test/platform-linux.test.ts); it is not asked here because whether it
  // sends depends on the notify-send and session bus of the machine the test runs on.
  for (const os of ['win32', 'freebsd'] as const) {
    it(`shows nothing on ${os}, and says why`, async () => {
      let ran = false;
      const sent = await showNotification(notice, () => (ran = true), os);
      assert.equal(ran, false);
      assert.equal(sent.sent, false);
      assert.match(sent.sent ? '' : sent.why, /cannot show notifications on .* yet/);
    });
  }

  it('reads the text back whole, in UTF-8, as the script does', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
    const script = `${READ_NOTICE} notice('${NOTIFY_ENV.title}') + '\\n' + notice('${NOTIFY_ENV.message}') + '\\n' + notice('BULBBOARD_NOTICE_NONE')`;
    const out = await new Promise<string>((resolve, reject) =>
      execFile(
        '/usr/bin/osascript',
        ['-l', 'JavaScript', '-e', script],
        { env: { PATH: '/usr/bin:/bin', [NOTIFY_ENV.title]: notice.title, [NOTIFY_ENV.message]: notice.message }, timeout: 30_000 },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      ),
    );
    assert.equal(out, `${notice.title}\n${notice.message}\n\n`);
  });
});

describe('a server the tests start never notifies', () => {
  it('knows a test home by its mark, and puts a notice in notifications.log instead of running osascript or notify-send', (t) => {
    assert.equal(isTestHome({ [TEST_HOME_ENV]: '1' }), true);
    for (const env of [{}, { [TEST_HOME_ENV]: '' }, { [TEST_HOME_ENV]: '0' }]) assert.equal(isTestHome(env), false, JSON.stringify(env));
    const dir = scratch(t, 'notice-log');
    const { notifyExec } = testHomeDeps(dir);
    notifyExec('/usr/bin/osascript', ['-l', 'JavaScript', '-e', 'fixed script'], { env: { [NOTIFY_ENV.title]: notice.title, [NOTIFY_ENV.message]: notice.message } });
    notifyExec('notify-send', ['-a', 'Bulbboard', 'plain text'], { env: {} });
    const lines = readFileSync(path.join(dir, NOTICE_LOG), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(lines, [
      { file: '/usr/bin/osascript', title: notice.title, message: notice.message },
      { file: 'notify-send', title: null, message: null, args: ['-a', 'Bulbboard', 'plain text'] },
    ]);
    assert.equal(statSync(path.join(dir, NOTICE_LOG)).mode & 0o777, 0o600, 'only its owner reads the log');
    // The folder of a test that ended: nothing to write to, and no error.
    assert.doesNotThrow(() => testHomeDeps(path.join(dir, 'gone')).notifyExec('notify-send', [], { env: {} }));
  });

  it('writes "New work is paused" to notifications.log when its limits cross the pause line, and shows it nowhere else', { skip: process.platform !== 'darwin' && 'macOS only' }, async (t) => {
    const home = scratch(t, 'notice-server');
    const appDir = path.join(home, '.config', 'bulbboard');
    mkdirSync(path.join(appDir, 'limits'), { recursive: true });
    // Notifications are on (the default): only the test home keeps this server from the person's Notification Center.
    writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off', checkForUpdates: 'off' }));
    const now = Date.now();
    writeFileSync(path.join(appDir, 'limits', 's1.json'), JSON.stringify({ writtenAt: now, observedAt: now, fiveHour: { used_percentage: 97, resets_at: Math.floor(now / 1000) + 3600 } }));
    const server = await startBulbboard({ PATH: '/usr/bin:/bin', HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_ROOTS: home });
    t.after(() => server.stop());
    const log = path.join(appDir, NOTICE_LOG);
    await waitFor(() => existsSync(log) && readFileSync(log, 'utf8').includes('New work is paused'), 'the pause notice in notifications.log');
    const [first] = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(first, { file: '/usr/bin/osascript', title: 'New work is paused', message: '97% of the 5-hour limit. Resume on the page, or wait for the reset.' });
    assert.match(server.output(), /Running as a test home: notices are written to .*notifications\.log and shown nowhere\./, 'the server says at its start that it is a test home');
  });
});
