// A test run, and a run in a mutation clone, only ever write a scratch HOME and config folder: the real
// ~/.config/bulbboard once got a runtime.json that named a deleted mutation clone as its root.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { userInfo } from 'node:os';
import path from 'node:path';
import { ISOLATED_FLAG, isolatedEnv, makeScratch } from '../scripts/isolated-env.ts';
import { cloneEnv } from '../scripts/mutation-check.ts';
import { testEnv } from '../scripts/test.ts';
import { appPaths } from '../src/paths.ts';
import { scratch } from './helpers.ts';

const realHome = userInfo().homedir; // from the account, not from HOME
const realConfig = path.join(realHome, '.config', 'bulbboard');

describe('the config folder of a test run', () => {
  it('is not the real one when the run comes from npm test or from a mutation clone', () => {
    const marked = process.env[ISOLATED_FLAG] === '1';
    if (/[\\/]mutation-[^\\/]+(?:[\\/]|$)/.test(process.cwd())) assert.ok(marked, 'a run in a mutation clone must get its environment from isolatedEnv');
    if (!marked) return; // A file run by hand with node --test keeps the person’s own environment.
    assert.notEqual(path.resolve(appPaths().dir), realConfig, 'the run resolves the real ~/.config/bulbboard');
    // The test process itself has the scratch HOME, and so do the browsers of the page tests it starts.
    assert.notEqual(path.resolve(process.env.HOME ?? ''), realHome, 'the test process keeps the real HOME');
    assert.ok(path.resolve(process.env.BULBBOARD_HOME ?? '').startsWith(path.resolve(process.env.HOME ?? '') + path.sep), 'BULBBOARD_HOME is not under the scratch HOME');
    // Under a HOME that does not exist, Playwright's WebKit lost its GPU process at every start, and then the page.
    assert.ok(statSync(process.env.HOME!, { throwIfNoEntry: false })?.isDirectory(), `the scratch HOME ${process.env.HOME} does not exist`);
  });

  it('isolatedEnv puts HOME and the config folder under the scratch folder, and replaces the real config folder variable', (t) => {
    const env = isolatedEnv({ HOME: '/Users/real', BULBBOARD_HOME: '/Users/real/old', KEEP: 'x' }, '/tmp/scratch-1');
    assert.equal(env.HOME, '/tmp/scratch-1/home');
    assert.equal(env.USERPROFILE, '/tmp/scratch-1/home');
    assert.equal(env.BULBBOARD_HOME, '/tmp/scratch-1/home/.config/bulbboard');
    assert.equal(env.KEEP, 'x');
    assert.equal(env[ISOLATED_FLAG], '1');
    // The scratch folder a runner makes holds that HOME already: the runners make theirs with makeScratch.
    const made = makeScratch('iso-', scratch(t, 'iso'));
    assert.ok(statSync(isolatedEnv({}, made).HOME!, { throwIfNoEntry: false })?.isDirectory(), 'makeScratch made no HOME folder');
  });

  it('what the two runners hand to a test run is that environment', () => {
    const real = { HOME: '/Users/real', BULBBOARD_HOME: '/Users/real/old' };
    for (const env of [testEnv(real, '/tmp/s2'), cloneEnv(real, '/tmp/s3')]) {
      assert.equal(env[ISOLATED_FLAG], '1');
      assert.ok(env.BULBBOARD_HOME!.startsWith('/tmp/'), String(env.BULBBOARD_HOME));
      // A scratch HOME in every run, Chrome or not: where a mutated config folder lookup falls back to.
      assert.ok(env.HOME!.startsWith('/tmp/'), `HOME ${env.HOME}`);
    }
  });
});
