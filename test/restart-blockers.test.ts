// What a restart nobody asked for may not cut off (src/restartBlockers.ts).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { RELEASE_MARK, inRunFolder, markRelease, releaseRunning, restartBlockers } from '../src/restartBlockers.ts';
import type { TerminalInfo } from '../src/terminals.ts';
import { scratch } from './helpers.ts';

const tab = (over: Partial<TerminalInfo>): TerminalInfo => ({ id: 't', kind: 'attach', label: 'tab', target: null, cwd: null, exited: false, exitCode: null, createdAt: 0, ...over });
const none = { startsInFlight: 0, queueStarting: [] as string[], heavyRuns: [] as string[], releasing: false, updateWindowOpen: false };

describe('restartBlockers', () => {
  it('is empty when nothing would be lost: no tabs, attach tabs (the session keeps running), ended tabs', () => {
    assert.deepEqual(restartBlockers({ terminals: [], ...none }), []);
    assert.deepEqual(restartBlockers({ terminals: [tab({ kind: 'attach', target: 'abc' }), tab({ kind: 'claude', exited: true }), tab({ kind: 'auth', exited: true })], ...none }), []);
  });

  it('names a running claude, auth or update tab: it is killed with the server and not saved', () => {
    for (const kind of ['claude', 'auth', 'update'] as const) {
      assert.deepEqual(restartBlockers({ terminals: [tab({ kind, label: `my ${kind}` })], ...none }), [`the terminal "my ${kind}" is still running`], kind);
    }
  });

  it('names a session start in flight, a queued start that is starting, a heavy run or a release in this folder, and the open Update window', () => {
    const cases: Array<[Partial<typeof none>, string[]]> = [
      [{ startsInFlight: 1 }, ['a session is starting']],
      [{ startsInFlight: 3, queueStarting: ['q-1'] }, ['3 sessions are starting', 'the queued start q-1 is starting']],
      [{ heavyRuns: ['npm test'] }, ['the heavy run npm test is running in this folder']],
      [{ releasing: true }, ['a release (npm run release) is being made in this folder']],
      [{ updateWindowOpen: true }, ['the Update window is open on the page']],
    ];
    for (const [over, reasons] of cases) assert.deepEqual(restartBlockers({ terminals: [], ...none, ...over }), reasons, JSON.stringify(over));
  });

  it('counts a heavy run in the folder Bulbboard runs from or below it, not in a worktree kept there or elsewhere', () => {
    const roots = ['/code/bulbboard', '/private/code/bulbboard'];
    const cases: Array<[string, boolean]> = [
      ['/code/bulbboard', true],
      ['/private/code/bulbboard/test', true],
      ['/code/bulbboard/.claude/worktrees/t1', false],
      ['/code/bulbboard/.claude/settings', true],
      ['/code/bulbboard-other', false],
      ['/code', false],
    ];
    for (const [cwd, here] of cases) assert.equal(inRunFolder(cwd, roots), here, cwd);
  });

  it('sees a release while its mark is there and its process lives, and not after', (t) => {
    const gitDir = scratch(t, 'release-mark');
    const unmark = markRelease(gitDir, 4242);
    assert.equal(releaseRunning(gitDir, (pid) => pid === 4242), true);
    assert.equal(releaseRunning(gitDir, () => false), false, 'a mark of a process that is gone counts for nothing');
    unmark();
    assert.equal(existsSync(path.join(gitDir, RELEASE_MARK)), false);
    assert.equal(releaseRunning(gitDir, () => true), false);
  });
});
