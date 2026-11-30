// scripts/record-fixtures.ts records the *.recorded.* fixtures in a temporary home. These cases cover
// what keeps it away from the real one and what it changes in a recording; the recording itself needs
// Claude Code, git and npm and is run by hand (docs/testing.md, "Recorded fixtures").
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { DEMO_HOME, assertTempHome, childEnv, leaks, normalise } from '../scripts/record-fixtures.ts';
import { removedLater, scratch } from './helpers.ts';

const recDir = () => realpathSync(scratch(null, 'rec'));

describe('assertTempHome', () => {
  const realHome = recDir();

  it('refuses the real home, a folder that holds it, and one inside it', () => {
    assert.throws(() => assertTempHome(realHome, realHome), /refusing to record/);
    assert.throws(() => assertTempHome(`${realHome}/`, realHome), /refusing to record/);
    assert.throws(() => assertTempHome(path.dirname(realHome), realHome), /refusing to record/);
    mkdirSync(path.join(realHome, 'tmp-home'), { recursive: true });
    assert.throws(() => assertTempHome(path.join(realHome, 'tmp-home'), realHome), /refusing to record/);
    assert.throws(() => assertTempHome('relative/home', realHome), /not an absolute path/);
  });

  it('refuses a home that reaches the real one through a link, its own or its .claude', () => {
    const linked = path.join(recDir(), 'home');
    symlinkSync(realHome, linked);
    assert.throws(() => assertTempHome(linked, realHome), /refusing to record/);
    const other = recDir();
    mkdirSync(path.join(realHome, '.claude'), { recursive: true });
    symlinkSync(path.join(realHome, '.claude'), path.join(other, '.claude'));
    assert.throws(() => assertTempHome(other, realHome), /leads into your own home/);
  });

  it('takes a folder of its own, and a sibling whose name only starts like the real home', () => {
    assert.doesNotThrow(() => assertTempHome(recDir(), realHome));
    const sibling = `${realHome}-recording`;
    mkdirSync(removedLater(sibling));
    assert.doesNotThrow(() => assertTempHome(sibling, realHome));
  });
});

describe('childEnv', () => {
  it('refuses to build an environment whose HOME is the real home', () => {
    const realHome = recDir();
    assert.throws(() => childEnv(realHome, realHome), /refusing to record/);
  });

  it('passes nothing of the shell it was started from but PATH, and the token only when given', () => {
    const realHome = recDir();
    const home = recDir();
    process.env.CLAUDE_CODE_SESSION_ID = 'leaked';
    try {
      const env = childEnv(home, realHome);
      assert.equal(env.HOME, home);
      assert.equal(env.USER, 'ada');
      assert.equal(env.CLAUDE_CODE_SESSION_ID, undefined);
      assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, undefined);
      const claude = Object.keys(env).filter((key) => /^CLAUDE/.test(key));
      assert.deepEqual(claude, ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'], 'none of the calling session’s variables');
      assert.equal(env.PATH, process.env.PATH);
      assert.equal(childEnv(home, realHome, 'sk-ant-oat01-x').CLAUDE_CODE_OAUTH_TOKEN, 'sk-ant-oat01-x');
    } finally {
      delete process.env.CLAUDE_CODE_SESSION_ID;
    }
  });
});

describe('normalise', () => {
  it('turns the temporary home into /Users/ada, in its /private/tmp and /tmp forms, and nothing else', () => {
    const home = '/private/tmp/sb-ada-x1Y2z3';
    const raw = `cwd ${home}/code/storefront; Run \`claude\` in /tmp/sb-ada-x1Y2z3/code/untrusted; keep /tmp/other`;
    assert.equal(normalise(raw, home), `cwd ${DEMO_HOME}/code/storefront; Run \`claude\` in ${DEMO_HOME}/code/untrusted; keep /tmp/other`);
    assert.equal(normalise('~/code/app ❯ ready', home), '~/code/app ❯ ready', 'a screen that shows ~ is left as it is');
  });
});

describe('leaks', () => {
  const opts = { home: '/private/tmp/sb-ada-x1Y2z3', realHome: '/Users/someone', user: 'someone', words: ['secret-project'] };

  it('finds what normalise missed, the real home and user, and the private words', () => {
    assert.deepEqual(leaks('in /private/tmp/sb-ada-x1Y2z3/code', opts), ['/private/tmp/sb-ada-x1Y2z3', 'sb-ada-x1Y2z3']);
    assert.deepEqual(leaks('a line wrapped at sb-ada-x1Y2z3/co', opts), ['sb-ada-x1Y2z3']);
    assert.deepEqual(leaks('/Users/someone/.claude', opts), ['/Users/someone', 'someone']);
    assert.deepEqual(leaks('the Secret-Project council', opts), ['secret-project']);
    assert.deepEqual(leaks('/Users/ada/code/storefront ❯ ready', opts), []);
  });

  it('ignores a user name too short to tell apart from a word', () => {
    assert.deepEqual(leaks('dev tools', { ...opts, user: 'dev' }), []);
  });
});
