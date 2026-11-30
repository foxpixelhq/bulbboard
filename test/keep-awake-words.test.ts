// What the page and the setting say about the holder: the server sends its name (KeepAwakeStatus.tool),
// and on Linux neither the page's words nor the setting's help may talk about caffeinate or "the Mac".
// public/awake.js is plain ES modules, so its word functions run here without a browser.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { awakeNow, awakeWords, awakeWorking } from '../public/awake.js';
import { KeepAwake } from '../src/keepAwake.ts';
import { platformFor } from '../src/platform/index.ts';
import { SETTINGS } from '../src/settings.ts';
import { fakeMachine } from './platform-helpers.ts';

const linux = platformFor('linux', fakeMachine({ paths: ['/run/systemd/system', '/usr/bin/systemd-inhibit', '/usr/bin/sh'] }).deps);
const mac = platformFor('darwin', fakeMachine().deps);
const status = (tool: string | undefined, extra: Record<string, unknown> = {}) => ({ mode: 'always', tool, running: true, since: null, working: 0, stopsAt: null, problem: null, ...extra });

describe('keep awake words', () => {
  it('the server status carries the holder the platform layer gave', () => {
    const spawn = () => ({ pid: 1, exited: new Promise<never>(() => {}), stop() {} });
    assert.equal(new KeepAwake({ spawn, hold: linux.keepAwake }).status().tool, 'systemd-inhibit');
    assert.equal(new KeepAwake({ spawn, hold: mac.keepAwake }).status().tool, 'caffeinate');
    assert.equal(new KeepAwake({ spawn, hold: platformFor('win32', fakeMachine().deps).keepAwake }).status().tool, 'the sleep inhibitor');
  });

  it('on Linux the sentences name systemd-inhibit and this computer, never caffeinate or the Mac', () => {
    const lines = [
      awakeNow(status('systemd-inhibit', { mode: 'off', running: false }), []).text,
      awakeNow(status('systemd-inhibit', { mode: 'while-working', running: false }), []).text,
      awakeNow(status('systemd-inhibit'), []).text,
      awakeNow(status('systemd-inhibit', { mode: 'while-working', working: 1 }), ['alpha']).text,
    ];
    assert.equal(lines[0], 'systemd-inhibit is not running: this computer sleeps as usual.');
    assert.match(lines[1]!, /^systemd-inhibit is not running now: /);
    assert.match(lines[2]!, /^systemd-inhibit is running, for as long as Bulbboard runs\.$/);
    assert.match(lines[3]!, /^systemd-inhibit is running for alpha\.$/);
    const words = awakeWords('systemd-inhibit');
    for (const text of [...lines, ...Object.values(words)]) assert.doesNotMatch(text, /caffeinate|\bMac|macOS|MacBook/, text);
    assert.equal(words.title, 'Keep the computer awake');
  });

  it('on a Mac, and for a server that sends no tool, the words stay as they were', () => {
    for (const tool of ['caffeinate', undefined]) {
      assert.equal(awakeNow(status(tool, { mode: 'off', running: false }), []).text, 'caffeinate is not running: the Mac sleeps as usual.');
      assert.equal(awakeWords(tool).title, 'Keep the Mac awake');
      assert.match(awakeWords(tool).explain, /macOS’s caffeinate/);
    }
  });

  it('lights the lamp Working only while a session works now; the tool running with none at work is Quiet, and says it runs', () => {
    const lamp = (extra: Record<string, unknown>, working: number, holders: string[] = ['alpha']) => awakeNow(status('caffeinate', extra), holders, working).lamp;
    assert.equal(lamp({ mode: 'while-working' }, 1), 'busy', 'a session works');
    assert.equal(lamp({ mode: 'always' }, 2), 'busy', 'always, and one works');
    assert.equal(lamp({ mode: 'always' }, 0, []), 'idle', 'always, and none works: the tool runs, the lamp is Quiet');
    assert.equal(lamp({ mode: 'while-working', stopsAt: 1_000 }, 0, []), 'idle', 'the minutes after the last one');
    assert.equal(lamp({ mode: 'while-working' }, 0), 'idle', 'held awake for a session that waits on others or sits at the plan limit: Quiet');
    assert.equal(lamp({ mode: 'off', running: false }, 3), 'off', 'off');
    assert.equal(lamp({ problem: 'Cannot start caffeinate.' }, 3), 'warn', 'a problem calls');
    assert.match(awakeNow(status('caffeinate', { mode: 'always' }), [], 0).text, /^caffeinate is running, for as long as Bulbboard runs\.$/, 'the sentence says it runs');
  });

  it('counts as working only the live sessions at work: not one on hold, at the limit or stopped, and the orchestrator when it works', () => {
    const session = (extra: Record<string, unknown>) => ({ live: true, activity: 'busy', waitingOn: null, ...extra });
    const state = {
      orchestrator: { session: session({}) },
      repos: [{ sessions: [session({}), session({ waitingOn: 'someone' }), session({ activity: 'limited' }), session({ live: false }), session({ activity: 'waiting' })] }],
      outsideSessions: [session({})],
    };
    assert.equal(awakeWorking(state), 3);
    assert.equal(awakeWorking({ ...state, orchestrator: { session: null }, outsideSessions: [] }), 1);
  });

  it('a problem is shown as the server wrote it', () => {
    assert.equal(awakeNow(status('systemd-inhibit', { problem: 'Under WSL, sleep is governed by Windows.' }), []).text, 'Under WSL, sleep is governed by Windows.');
  });

  it('the setting help names both holders, so it is true on either system', () => {
    const help = SETTINGS.keepAwake.help;
    assert.match(help, /caffeinate on a Mac, systemd-inhibit on Linux/);
    assert.doesNotMatch(help, /^Runs caffeinate/);
  });
});
