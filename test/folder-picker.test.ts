// Add folder's system window in a browser (src/folderPicker.ts): osascript's answer read as chosen, cancelled or
// blocked, the command it runs, and the folders.choose action around it (one window at a time, the repos counted
// as guide.count counts them). The runner is a fake: no window opens.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { guideActions } from '../src/actions/guide.ts';
import type { ActionContext } from '../src/actions/context.ts';
import { OSASCRIPT, PICK_ARGS, PICK_TIMEOUT_MS, folderPickOf, pickFolder } from '../src/folderPicker.ts';
import type { RunResult } from '../src/run.ts';
import { scratch } from './helpers.ts';

const ran = (r: Partial<RunResult>): RunResult => ({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 1, truncated: false, ...r });

describe('the folder window in a browser', () => {
  it('reads osascript’s answer as a folder, a cancel, or a reason it could not open', () => {
    const rows: Array<[Partial<RunResult>, ReturnType<typeof folderPickOf>]> = [
      [{ stdout: '/Users/ada/work/\n' }, { kind: 'chosen', path: '/Users/ada/work' }],
      [{ stdout: '/\n' }, { kind: 'chosen', path: '/' }],
      [{ code: 1, stderr: '0:80: execution error: User canceled. (-128)\n' }, { kind: 'cancelled' }],
      [{ code: 1, stderr: 'execution error: Not authorized to send Apple events to System Events. (-1743)\n' }, { kind: 'blocked', reason: 'macOS did not open the folder window: execution error: Not authorized to send Apple events to System Events. (-1743)' }],
      [{ code: 1, stderr: '' }, { kind: 'blocked', reason: 'macOS did not open the folder window.' }],
      [{ code: 0, stdout: 'not a path' }, { kind: 'blocked', reason: 'macOS did not open the folder window.' }],
      [{ code: null, timedOut: true }, { kind: 'blocked', reason: 'The folder window stayed open too long and was given up.' }],
      [{ code: null, spawnError: 'ENOENT' }, { kind: 'blocked', reason: 'osascript could not start: ENOENT' }],
    ];
    for (const [result, want] of rows) assert.deepEqual(folderPickOf(ran(result)), want, JSON.stringify(result));
  });

  it('runs macOS’s own osascript with a time limit, and opens nothing where there is no folder window', async () => {
    const calls: Array<[string, string[], number]> = [];
    const run = async (command: string, args: string[], o: { timeoutMs: number }) => {
      calls.push([command, args, o.timeoutMs]);
      return ran({ stdout: '/Users/ada/work\n' });
    };
    assert.deepEqual(await pickFolder('darwin', run), { kind: 'chosen', path: '/Users/ada/work' });
    assert.deepEqual(calls, [[OSASCRIPT, PICK_ARGS, PICK_TIMEOUT_MS]]);
    assert.equal(OSASCRIPT, '/usr/bin/osascript');
    assert.ok(PICK_ARGS.join(' ').includes('choose folder'), 'the system’s folder window, not a file one');
    for (const os of ['linux', 'win32'] as const) assert.equal((await pickFolder(os, run)).kind, 'blocked', os);
    assert.equal(calls.length, 1, 'nothing ran elsewhere');
  });

  it('folders.choose answers each outcome, counts the repos of a chosen folder, and opens one window at a time', async () => {
    const home = scratch(null, 'picker');
    const work = path.join(home, 'work');
    for (const repo of ['one', 'two']) mkdirSync(path.join(work, repo, '.git'), { recursive: true });
    let answer = ran({ stdout: `${work}/\n` });
    let release: () => void = () => {};
    let hold = false;
    const run = async (command: string) => {
      if (command === OSASCRIPT && hold) await new Promise<void>((resolve) => (release = resolve));
      return command === OSASCRIPT ? answer : ran({ code: 1 });
    };
    const ctx = { home, run, platform: { os: 'darwin' }, settings: { get: () => 3 } } as unknown as ActionContext;
    const action = guideActions(ctx)['folders.choose']!;
    const choose = async () => (await action.run({}, { kind: 'page' } as never)).body as Record<string, unknown>;
    assert.ok(action.pageOnly, 'only the person opens a window on their screen');

    assert.deepEqual(await choose(), { ok: true, message: '2 repos.', outcome: 'chosen', path: work, repos: 2, risk: null });
    answer = ran({ code: 1, stderr: 'User canceled. (-128)' });
    assert.deepEqual(await choose(), { ok: true, message: 'No folder chosen.', outcome: 'cancelled' });
    answer = ran({ code: 1, stderr: 'Not authorized (-1743)' });
    assert.deepEqual(await choose(), { ok: true, message: 'macOS did not open the folder window: Not authorized (-1743) Type the path instead.', outcome: 'blocked' });

    hold = true;
    const first = action.run({}, { kind: 'page' } as never);
    const second = (await action.run({}, { kind: 'page' } as never)).body as Record<string, unknown>;
    assert.deepEqual([second.ok, second.message], [false, 'The folder window is open already.']);
    release();
    await first;
    hold = false;
    assert.equal((await choose()).outcome, 'blocked', 'the window closed: the next click opens one again');
  });
});
