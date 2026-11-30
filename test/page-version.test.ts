// Which of the page and its server is older (public/build-order.js, serverOlderThanPage): a reload mends a page older than its
// server, only a restart mends a server older than its page. Versions order the builds; two commits of the same version
// can only be ordered by the server, which says in its build whether the disk it runs from is newer than what it runs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { serverOlderThanPage } from '../public/build-order.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const STALE = { staleSince: 1, newer: true, running: { version: '0.82.0', commit: A }, disk: { version: '0.82.0', commit: B } };

describe('which is older, the page or its server', () => {
  it('orders different versions by the version, whatever the server says', () => {
    assert.equal(serverOlderThanPage({ version: '0.82.0', commit: null }, { version: '0.81.2', commit: null }), true);
    assert.equal(serverOlderThanPage({ version: '0.81.2', commit: null }, { version: '0.82.0', commit: null }), false);
    assert.equal(serverOlderThanPage({ version: '0.82.0', commit: B }, { version: '0.82.0', commit: A }, null), false, 'no word from the server about the commits');
  });

  it('orders two commits of one version by what the server says about its disk: the page is the disk, the server is what runs', () => {
    const page = { version: '0.82.0', commit: B };
    const server = { version: '0.82.0', commit: A };
    assert.equal(serverOlderThanPage(page, server, STALE), true);
    assert.equal(serverOlderThanPage(page, server, { ...STALE, staleSince: null }), false, 'the disk is what runs: nothing is newer');
    assert.equal(serverOlderThanPage(page, server, { ...STALE, newer: false }), false, 'another branch is not a newer build');
    assert.equal(serverOlderThanPage({ version: '0.82.0', commit: A }, { version: '0.82.0', commit: B }, STALE), false, 'a page older than the disk is not the page of the disk');
    assert.equal(serverOlderThanPage(page, { version: '0.82.0', commit: null }, STALE), false, 'a server that tells no commit');
    assert.equal(serverOlderThanPage(page, page, STALE), false, 'the same build');
    const other = { version: '0.82.0', commit: 'c'.repeat(40) };
    assert.equal(serverOlderThanPage(other, server, STALE), false, 'a page that is not the build on disk says nothing about the disk being newer than the server');
    assert.equal(serverOlderThanPage(page, other, STALE), false, 'a server that is not the build the state says runs: the state is about another one');
  });
});
