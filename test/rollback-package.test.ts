// `npm run rollback` after an update that a package manager made: there are no commits to go back
// to, so it says the way back in words and changes nothing.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { rollback } from '../scripts/rollback.ts';
import type { Runner } from '../src/run.ts';
import { scratch } from './helpers.ts';

function attempt(record: Record<string, unknown>) {
  const dir = scratch(null, 'rollback-pkg');
  const recordFile = path.join(dir, 'last-update.json');
  mkdirSync(dir, { recursive: true });
  writeFileSync(recordFile, JSON.stringify(record));
  const ran: string[] = [];
  const run: Runner = async (command, args) => {
    ran.push([command, ...args].join(' '));
    throw new Error('rollback of a package update must run nothing');
  };
  return { ran, go: () => rollback({ root: '/anywhere/lib/node_modules/bulbboard', recordFile, run, uid: 501 }) };
}

describe('rollback after a Homebrew or npm update', () => {
  it('npm: names the command that goes back, runs nothing', async () => {
    const { ran, go } = attempt({ root: '/anywhere/lib/node_modules/bulbboard', from: '1.2.0', to: '1.3.0', kind: 'npm', mode: 'package', fromCommit: null, toCommit: null, undo: 'npm i -g bulbboard@1.2.0', at: 1 });
    const result = await go();
    assert.equal(result.ok, false);
    assert.match(result.message, /installed by npm.*npm i -g bulbboard@1\.2\.0/s);
    assert.deepEqual(ran, []);
  });

  it('brew: says brew keeps no older versions', async () => {
    const { ran, go } = attempt({
      root: '/x',
      from: '1.2.0',
      to: '1.3.0',
      kind: 'homebrew',
      mode: 'package',
      fromCommit: null,
      toCommit: null,
      undo: null,
      rollback: 'Homebrew keeps no older versions, so an update cannot be undone with brew. Wait for a fix, or install the previous version with npm: npm i -g bulbboard@1.2.0',
      at: 1,
    });
    const result = await go();
    assert.equal(result.ok, false);
    assert.match(result.message, /Homebrew.*cannot be undone with brew.*npm i -g bulbboard@1\.2\.0/s);
    assert.deepEqual(ran, []);
  });

  it('a package record with nothing in it is still not mistaken for a clone record', async () => {
    const { ran, go } = attempt({ root: '/x', from: '1.2.0', to: '1.3.0', kind: 'npm', mode: 'package', fromCommit: null, toCommit: null, undo: null, at: 1 });
    const result = await go();
    assert.equal(result.ok, false);
    assert.doesNotMatch(result.message, /not an update record/);
    assert.deepEqual(ran, []);
  });
});
