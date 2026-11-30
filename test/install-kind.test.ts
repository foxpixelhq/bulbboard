// How this copy of Bulbboard was installed (installInfo) and the node path that survives an upgrade
// (stableNode). The file system is injected, so no test needs a real
// Homebrew, npm prefix or git clone.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { type InstallFs, installInfo, installPrefix, sessionPair, stableNode } from '../src/installKind.ts';

/** A fake file system: `files` maps a path to its text (a directory or empty file is ''), `links` a path to
 *  what realpath answers (a path not listed is its own realpath when it exists). */
function fakeFs(files: Record<string, string>, links: Record<string, string> = {}): InstallFs {
  const exists = (p: string) => p in files || p in links;
  return {
    exists,
    readText: (p) => files[p],
    realpath: (p) => (p in links ? links[p] : exists(p) ? p : undefined),
  };
}

const BREW_ROOT = '/opt/homebrew/Cellar/bulbboard/1.2.0/libexec/lib/node_modules/bulbboard';
const BREW_NODE = '/opt/homebrew/Cellar/node/26.13.0_1/bin/node';
const brewFiles = {
  [`${BREW_ROOT}/install.json`]: JSON.stringify({ kind: 'homebrew' }),
  [`${BREW_ROOT}/bin/bulbboard.mjs`]: '',
  '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard/bin/bulbboard.mjs': '',
};
const brewLinks = {
  '/opt/homebrew/opt/bulbboard': '/opt/homebrew/Cellar/bulbboard/1.2.0',
  '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard': BREW_ROOT,
  '/opt/homebrew/opt/node/bin/node': BREW_NODE,
  [BREW_NODE]: BREW_NODE,
};

describe('installInfo: the order of 4.1', () => {
  it('homebrew: root/install.json with kind homebrew; the saved paths use opt, not Cellar', () => {
    const info = installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: fakeFs(brewFiles, brewLinks) });
    assert.equal(info.kind, 'homebrew');
    assert.equal(info.root, BREW_ROOT);
    assert.equal(info.stableRoot, '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard');
    assert.equal(info.node, '/opt/homebrew/opt/node/bin/node');
    assert.equal(info.script, `${info.stableRoot}/bin/bulbboard.mjs`);
    for (const p of [info.stableRoot, info.node, info.script]) assert.ok(!p?.includes('/Cellar/'), `${p} names Cellar`);
  });

  it('install.json of another kind, or not JSON, is not homebrew', () => {
    for (const text of [JSON.stringify({ kind: 'npm' }), 'not json', '[]', 'null']) {
      const fs = fakeFs({ [`${BREW_ROOT}/install.json`]: text });
      assert.equal(installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs }).kind, 'unknown', text);
    }
  });

  it('clone: a .git directory next to the code; root, stableRoot stay the clone', () => {
    const root = '/Users/me/dev/bulbboard';
    const fs = fakeFs({ [`${root}/.git`]: '' });
    const info = installInfo({ root, execPath: '/usr/local/bin/node', fs });
    assert.equal(info.kind, 'clone');
    assert.equal(info.stableRoot, root);
    assert.equal(info.node, '/usr/local/bin/node');
    assert.equal(info.script, `${root}/bin/bulbboard.mjs`);
  });

  it('clone: a worktree has a .git file, not a directory', () => {
    const root = '/Users/me/dev/bulbboard/.claude/worktrees/x';
    const fs = fakeFs({ [`${root}/.git`]: 'gitdir: /Users/me/dev/bulbboard/.git/worktrees/x\n' });
    assert.equal(installInfo({ root, execPath: '/usr/local/bin/node', fs }).kind, 'clone');
  });

  it('install.json wins over .git (a formula install is never a clone)', () => {
    const fs = fakeFs({ ...brewFiles, [`${BREW_ROOT}/.git`]: '' }, brewLinks);
    assert.equal(installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs }).kind, 'homebrew');
  });

  it('npm: <prefix>/lib/node_modules/bulbboard with <prefix>/bin/bulbboard linked to our bin', () => {
    const root = '/usr/local/lib/node_modules/bulbboard';
    const fs = fakeFs(
      { [`${root}/bin/bulbboard.mjs`]: '', '/usr/local/bin/bulbboard': '' },
      { '/usr/local/bin/bulbboard': `${root}/bin/bulbboard.mjs` },
    );
    const info = installInfo({ root, execPath: '/usr/local/bin/node', fs });
    assert.equal(info.kind, 'npm');
    assert.equal(info.stableRoot, root);
    assert.equal(info.node, '/usr/local/bin/node');
  });

  it('npm: a bin link that points somewhere else is unknown', () => {
    const root = '/usr/local/lib/node_modules/bulbboard';
    const fs = fakeFs(
      { [`${root}/bin/bulbboard.mjs`]: '', '/usr/local/bin/bulbboard': '' },
      { '/usr/local/bin/bulbboard': '/elsewhere/bin/bulbboard.mjs' },
    );
    assert.equal(installInfo({ root, execPath: '/usr/local/bin/node', fs }).kind, 'unknown');
  });

  it('npm: no bin link at all is unknown', () => {
    const root = '/usr/local/lib/node_modules/bulbboard';
    assert.equal(installInfo({ root, execPath: '/usr/local/bin/node', fs: fakeFs({ [`${root}/bin/bulbboard.mjs`]: '' }) }).kind, 'unknown');
  });

  it('npx: /_npx/ in the root; nothing is stable, so there is no stableRoot, node or script', () => {
    const root = '/Users/me/.npm/_npx/9f1c2d3e4a5b6c7d/node_modules/bulbboard';
    const info = installInfo({ root, execPath: '/usr/local/bin/node', fs: fakeFs({}) });
    assert.equal(info.kind, 'npx');
    assert.equal(info.root, root);
    assert.equal(info.stableRoot, null);
    assert.equal(info.node, null);
    assert.equal(info.script, null);
  });

  it('npx is checked before npm (an npx cache that looks like a prefix)', () => {
    const root = '/Users/me/.npm/_npx/abc/lib/node_modules/bulbboard';
    const fs = fakeFs({ '/Users/me/.npm/_npx/abc/bin/bulbboard': '' }, { '/Users/me/.npm/_npx/abc/bin/bulbboard': `${root}/bin/bulbboard.mjs` });
    assert.equal(installInfo({ root, execPath: '/usr/local/bin/node', fs }).kind, 'npx');
  });

  it('unknown: anything else keeps root as stableRoot', () => {
    const root = '/srv/apps/bulbboard-unpacked';
    const info = installInfo({ root, execPath: '/usr/local/bin/node', fs: fakeFs({}) });
    assert.equal(info.kind, 'unknown');
    assert.equal(info.stableRoot, root);
    assert.equal(info.script, `${root}/bin/bulbboard.mjs`);
  });

  it('homebrew whose opt link does not lead back to this root keeps the root (no wrong path saved)', () => {
    const links = { ...brewLinks, '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard': '/opt/homebrew/Cellar/bulbboard/9.9.9/libexec/lib/node_modules/bulbboard' };
    const info = installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: fakeFs(brewFiles, links) });
    assert.equal(info.kind, 'homebrew');
    assert.equal(info.stableRoot, BREW_ROOT);
  });
});

describe('stableNode: execPath to the path that survives an upgrade', () => {
  const fs = fakeFs(
    {},
    {
      '/opt/homebrew/opt/node/bin/node': BREW_NODE,
      '/opt/homebrew/Cellar/node/26.13.0_1/bin/node': BREW_NODE,
      '/opt/homebrew/opt/node@24/bin/node': '/opt/homebrew/Cellar/node@24/24.11.1/bin/node',
      '/opt/homebrew/Cellar/node@24/24.11.1/bin/node': '/opt/homebrew/Cellar/node@24/24.11.1/bin/node',
      '/usr/local/opt/node/bin/node': '/usr/local/Cellar/node/26.13.0_1/bin/node',
      '/usr/local/Cellar/node/26.13.0_1/bin/node': '/usr/local/Cellar/node/26.13.0_1/bin/node',
    },
  );

  it('Cellar node becomes opt/node, with no /Cellar/ left', () => {
    const r = stableNode(BREW_NODE, fs);
    assert.equal(r.path, '/opt/homebrew/opt/node/bin/node');
    assert.ok(!r.path.includes('/Cellar/'));
    assert.equal(r.pinned, undefined);
  });

  it('Cellar node@24 becomes opt/node@24', () => {
    const r = stableNode('/opt/homebrew/Cellar/node@24/24.11.1/bin/node', fs);
    assert.equal(r.path, '/opt/homebrew/opt/node@24/bin/node');
    assert.ok(!r.path.includes('/Cellar/'));
  });

  it('an Intel prefix (/usr/local) maps the same way', () => {
    assert.equal(stableNode('/usr/local/Cellar/node/26.13.0_1/bin/node', fs).path, '/usr/local/opt/node/bin/node');
  });

  it('opt that points at another node version is not used (it would not be the same file)', () => {
    const other = fakeFs({}, { '/opt/homebrew/opt/node/bin/node': '/opt/homebrew/Cellar/node/27.0.0/bin/node', [BREW_NODE]: BREW_NODE });
    assert.equal(stableNode(BREW_NODE, other).path, BREW_NODE);
  });

  it('opt that does not exist is not used', () => {
    assert.equal(stableNode(BREW_NODE, fakeFs({ [BREW_NODE]: '' })).path, BREW_NODE);
  });

  const pinnedCases: [string, string, string, string][] = [
    ['nvm', '/Users/me/.nvm/versions/node/v24.11.0/bin/node', 'nvm', 'v24.11.0'],
    ['fnm', '/Users/me/Library/Application Support/fnm/node-versions/v24.11.0/installation/bin/node', 'fnm', 'v24.11.0'],
    ['fnm (XDG)', '/Users/me/.local/share/fnm/node-versions/v24.11.0/installation/bin/node', 'fnm', 'v24.11.0'],
    ['volta', '/Users/me/.volta/tools/image/node/24.11.0/bin/node', 'volta', 'v24.11.0'],
    ['asdf', '/Users/me/.asdf/installs/nodejs/24.11.0/bin/node', 'asdf', 'v24.11.0'],
    ['mise', '/Users/me/.local/share/mise/installs/node/24.11.0/bin/node', 'mise', 'v24.11.0'],
  ];
  for (const [name, execPath, manager, version] of pinnedCases) {
    it(`${name}: the path stays, marked pinned to ${manager} ${version}`, () => {
      const r = stableNode(execPath, fs);
      assert.equal(r.path, execPath);
      assert.deepEqual(r.pinned, { manager, version });
    });
  }

  it('a system node (/usr/local/bin/node) stays and is not pinned', () => {
    const r = stableNode('/usr/local/bin/node', fs);
    assert.equal(r.path, '/usr/local/bin/node');
    assert.equal(r.pinned, undefined);
  });
});

describe('sessionPair: what hooks and briefs hand to sessions', () => {
  const running = { node: '/running/bin/node', script: '/running/bin/bulbboard.mjs' };

  it('is the stable pair, so a worker keeps working after brew upgrade removed the old Cellar', () => {
    const info = installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: fakeFs(brewFiles, brewLinks) });
    const pair = sessionPair(info, { node: BREW_NODE, script: `${BREW_ROOT}/bin/bulbboard.mjs` });
    assert.equal(pair.node, '/opt/homebrew/opt/node/bin/node');
    assert.equal(pair.script, '/opt/homebrew/opt/bulbboard/libexec/lib/node_modules/bulbboard/bin/bulbboard.mjs');
    assert.ok(!`${pair.node}${pair.script}`.includes('/Cellar/'));
  });

  it('for npx, which has no stable pair, is the running one', () => {
    const root = '/Users/me/.npm/_npx/9f1c2d3e4a5b6c7d/node_modules/bulbboard';
    assert.deepEqual(sessionPair(installInfo({ root, execPath: '/usr/local/bin/node', fs: fakeFs({}) }), running), running);
  });
});

describe('installPrefix: the folder a brew or npm install lives under', () => {
  it('homebrew from its Cellar root, or from the opt link; npm from lib/node_modules; none for the rest', () => {
    const brew = installInfo({ root: BREW_ROOT, execPath: BREW_NODE, fs: fakeFs(brewFiles, brewLinks) });
    assert.equal(installPrefix(brew), '/opt/homebrew');
    assert.equal(installPrefix({ kind: 'homebrew', root: BREW_ROOT, stableRoot: null }), '/opt/homebrew', 'from the Cellar root alone');
    assert.equal(installPrefix({ kind: 'homebrew', root: '/somewhere/else', stableRoot: '/usr/local/opt/bulbboard/libexec/lib/node_modules/bulbboard' }), '/usr/local');
    assert.equal(installPrefix({ kind: 'npm', root: '/Users/me/.nvm/versions/node/v24.11.0/lib/node_modules/bulbboard', stableRoot: null }), '/Users/me/.nvm/versions/node/v24.11.0');
    for (const kind of ['clone', 'npx', 'unknown'] as const) assert.equal(installPrefix({ kind, root: '/x/lib/node_modules/bulbboard', stableRoot: null }), null, kind);
    assert.equal(installPrefix({ kind: 'npm', root: '/not/the/layout', stableRoot: null }), null);
  });
});
