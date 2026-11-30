import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { Session } from '../src/parsers/agents.ts';
import { assignSessions, isInside, normaliseOrigin, repoBelow, sameOriginClones } from '../src/model.ts';

const session = (sessionId: string, cwd: string): Session => ({
  sessionId,
  id: null,
  cwd,
  name: null,
  kind: 'interactive',
  status: 'idle',
  state: null,
  waitingFor: null,
  activity: 'idle',
  live: true,
  pid: null,
  startedAt: null,
});

describe('assignSessions', () => {
  it('places a session on the deepest repo that holds its folder', () => {
    const repos = ['/code/ada-labs', '/code/ada-labs/ada-labs', '/code/web'];
    const { byRepo, outside } = assignSessions(repos, [
      session('a', '/code/ada-labs/ada-labs'),
      session('b', '/code/ada-labs/ada-labs/src/game'),
      session('c', '/code/web/'),
      session('d', '/code/ada-labs/docs'),
      session('e', '/code/webby'),
      session('f', '/Users/dev'),
    ]);
    assert.deepEqual(byRepo.get('/code/ada-labs/ada-labs')?.map((s) => s.sessionId), ['a', 'b']);
    assert.deepEqual(byRepo.get('/code/web')?.map((s) => s.sessionId), ['c']);
    assert.deepEqual(byRepo.get('/code/ada-labs')?.map((s) => s.sessionId), ['d']);
    assert.deepEqual(outside.map((s) => s.sessionId), ['e', 'f']);
  });
});

describe('repoBelow', () => {
  const repos = ['/d/ada-labs/ada-labs', '/d/two/a', '/d/two/b', '/d/solo', '/d/deep/x/y'];

  it('finds the one repo directly below a folder that is no repo', () => {
    assert.equal(repoBelow('/d/ada-labs', repos), '/d/ada-labs/ada-labs');
    assert.equal(repoBelow('/d/ada-labs/', repos), '/d/ada-labs/ada-labs');
  });

  it('says nothing when there are two repos, none, or only a deeper one', () => {
    assert.equal(repoBelow('/d/two', repos), null);
    assert.equal(repoBelow('/d/empty', repos), null);
    assert.equal(repoBelow('/d/deep', repos), null, 'a repo two levels down is not directly below');
  });

  it('leaves a scan root alone even when it holds exactly one repo', () => {
    assert.equal(repoBelow('/d/ada-labs', repos, ['/d/ada-labs']), null);
    assert.equal(repoBelow('/d/ada-labs', repos, ['/d/ada-labs/']), null);
    assert.equal(repoBelow('/d/ada-labs', repos, ['/d']), '/d/ada-labs/ada-labs');
  });

  it('does not match a folder that merely shares a prefix', () => {
    assert.equal(repoBelow('/d/go', repos), null);
  });
});

describe('assignSessions from a parent folder', () => {
  const repos = ['/d/ada-labs/ada-labs', '/d/two/a', '/d/two/b'];

  it('puts a session in the parent folder on its one repo and marks it', () => {
    const inParent = session('p', '/d/ada-labs');
    const inRepo = session('r', '/d/ada-labs/ada-labs');
    const { byRepo, outside, viaParent } = assignSessions(repos, [inParent, inRepo]);
    assert.deepEqual(byRepo.get('/d/ada-labs/ada-labs')?.map((x) => x.sessionId), ['p', 'r']);
    assert.deepEqual(outside, []);
    assert.deepEqual([...viaParent].map((x) => x.sessionId), ['p']);
  });

  it('keeps sessions outside for several repos, none, or a scan root', () => {
    const { byRepo, outside, viaParent } = assignSessions(repos, [session('t', '/d/two'), session('n', '/d/none'), session('root', '/d/ada-labs')], ['/d/ada-labs']);
    assert.equal(byRepo.size, 0);
    assert.deepEqual(outside.map((x) => x.sessionId), ['t', 'n', 'root']);
    assert.equal(viaParent.size, 0);
  });
});

describe('isInside', () => {
  it('holds for the folder itself and below, not for a sibling with the same prefix', () => {
    assert.equal(isInside('/r/abc', '/r'), true);
    assert.equal(isInside('/r', '/r/'), true);
    assert.equal(isInside('/rx', '/r'), false);
  });
});

describe('normaliseOrigin', () => {
  it('maps ssh, scp-style and https remotes to one key', () => {
    const key = 'github.com/acme/mobile-app';
    assert.equal(normaliseOrigin('git@github.com:Acme/mobile-app.git'), key);
    assert.equal(normaliseOrigin('https://github.com/Acme/mobile-app'), key);
    assert.equal(normaliseOrigin('ssh://git@github.com/Acme/mobile-app.git/'), key);
  });
});

describe('sameOriginClones', () => {
  it('lists the other clones that push to the same origin', () => {
    const clones = sameOriginClones([
      { path: '/c/app', origin: 'git@github.com:Org/app.git' },
      { path: '/c/app-2', origin: 'https://github.com/org/app' },
      { path: '/c/app-3', origin: 'https://github.com/org/app.git' },
      { path: '/c/solo', origin: 'https://github.com/org/solo.git' },
      { path: '/c/local', origin: null },
    ]);
    assert.deepEqual(clones.get('/c/app-2'), ['/c/app', '/c/app-3']);
    assert.equal(clones.has('/c/solo'), false);
    assert.equal(clones.has('/c/local'), false);
  });
});
