import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { scratch } from './helpers.ts';
import { findPrivate, localWords } from './private-words.ts';

describe('findPrivate', () => {
  it("finds this Mac's home folder and any home that is not made up", () => {
    assert.equal(findPrivate('cwd: /Users/zed/code/app', { home: '/Users/zed', words: [] }), '/Users/zed');
    assert.equal(findPrivate('see /Users/someone/notes.md', { home: '/home/ci', words: [] }), '/Users/someone');
    assert.equal(findPrivate('/Users/ada/code/storefront and /Users/dev/app', { home: '/home/ci', words: [] }), null);
  });

  it('finds a word of the local list in any case, and nothing in plain text', () => {
    assert.equal(findPrivate('the Secret-Project council', { home: '/home/ci', words: ['secret-project'] }), 'secret-project');
    assert.equal(findPrivate('a made-up machine', { home: '/home/ci', words: ['secret-project'] }), null);
  });

  it('reads the local list, skipping blank lines and comments, and none when it is missing', (t) => {
    const dir = scratch(t, 'words');
    const file = path.join(dir, 'words.txt');
    writeFileSync(file, '# my private names\nsecret-project\n\n  other-thing  # a repo\n');
    assert.deepEqual(localWords(file), ['secret-project', 'other-thing']);
    assert.deepEqual(localWords(path.join(dir, 'missing.txt')), []);
  });
});
