// A clone is updated under a running server: a pull, a merge or a release script moves the files the launchd server runs
// from, while its code stays the one it started with. Once it sent the new public/ files against its old state
// and the page could not draw (finding page-newer-than-server-after-git-update). The server now keeps sending
// the page it started with until it restarts, says on the exchange lamp that the disk is newer, and restarts
// only when the person clicks Restart to update (docs/updates.md, "A clone you update with git").
// A real server (src/main.ts) runs from a copy of the checkout in a scratch folder that is a git clone.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, cpSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_MODULES, emptySessionList, scratch, startBulbboard, stopChild } from './helpers.ts';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const TOKEN = 'page-skew-token-0123456789abcdef';
const OLD = 'OLD-PAGE-MARKER';
const NEW = 'NEW-PAGE-MARKER';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe', env: { PATH: '/usr/bin:/bin', HOME: cwd } });

interface Clone {
  root: string;
  port: number;
  call(method: string, route: string, body?: unknown): Promise<{ status: number; text: string; json: () => any }>;
}

/**
 * A copy of this checkout (as small as the server needs) with a server running from it: a git clone, or the folder
 * `npm i -g` makes (<prefix>/lib/node_modules/bulbboard, with <prefix>/bin/bulbboard linked to it, no .git).
 */
async function startInstall(t: { after(fn: () => void | Promise<void>): void }, kind: 'clone' | 'npm' = 'clone'): Promise<Clone> {
  const home = scratch(t, 'page-skew');
  const root = kind === 'clone' ? path.join(home, 'clone') : path.join(home, 'prefix', 'lib', 'node_modules', 'bulbboard');
  mkdirSync(root, { recursive: true });
  // The package has lib/*.js built from src/ and no src/: Node does not strip types under node_modules (tsconfig.build.json).
  for (const name of ['package.json', 'CHANGELOG.md', 'public', 'reviewers', 'skills', 'bin', ...(kind === 'clone' ? ['src'] : [])]) cpSync(path.join(REPO, name), path.join(root, name), { recursive: true });
  if (kind === 'npm') execFileSync(process.execPath, [path.join(NODE_MODULES, 'typescript', 'bin', 'tsc'), '-p', path.join(REPO, 'tsconfig.build.json'), '--outDir', path.join(root, 'lib')], { cwd: REPO, stdio: 'pipe' });
  symlinkSync(NODE_MODULES, path.join(root, 'node_modules'));
  appendFileSync(path.join(root, 'public', 'app.js'), `\n// ${OLD}\n`);
  if (kind === 'clone') {
    writeFileSync(path.join(root, '.gitignore'), 'node_modules\n');
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'the version the server starts with');
  } else {
    mkdirSync(path.join(home, 'prefix', 'bin'));
    symlinkSync('../lib/node_modules/bulbboard/bin/bulbboard.mjs', path.join(home, 'prefix', 'bin', 'bulbboard'));
  }
  const appDir = path.join(home, '.config', 'bulbboard');
  mkdirSync(appDir, { recursive: true });
  // An npm install would ask the registry for a newer version: not in a test.
  writeFileSync(path.join(appDir, 'settings.json'), JSON.stringify({ adaptToMac: 'off', checkForUpdates: 'off' }));
  const started = await startBulbboard(
    { PATH: `${emptySessionList(home)}:/usr/bin:/bin`, HOME: home, BULBBOARD_HOME: appDir, BULBBOARD_TOKEN: TOKEN, BULBBOARD_ROOTS: path.join(home, 'code'), BULBBOARD_OPERATOR: 'Ada' },
    { main: kind === 'clone' ? path.join(root, 'src', 'main.ts') : path.join(root, 'lib', 'main.js') },
  );
  t.after(() => stopChild(started.child));
  const { port } = started;
  const call: Clone['call'] = (method, route, body) =>
    new Promise((resolve, reject) => {
      const req = request(
        { host: '127.0.0.1', port, method, path: route, headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` } },
        (res) => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => (text += chunk));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, text, json: () => JSON.parse(text) }));
        },
      );
      req.on('error', reject);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  return { root, port, call };
}

/** What a release script and a pull do (and `npm i -g`, which only replaces the files): new page files, a version bump and, in a clone, a commit. */
function mergeRelease(root: string, { commit = true } = {}): void {
  writeFileSync(path.join(root, 'public', 'app.js'), `// ${NEW}\nthrow new Error('the new page needs a state shape the old server does not send');\n`);
  writeFileSync(path.join(root, 'public', 'added.js'), `// ${NEW}\n`);
  rmSync(path.join(root, 'public', 'status.js'));
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  writeFileSync(path.join(root, 'package.json'), `${JSON.stringify({ ...pkg, version: '9.9.9' }, null, 2)}\n`);
  if (!commit) return;
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'the release merged into the checkout');
}

describe('an npm install replaced under its running server', () => {
  it('keeps sending the page it started with, as a clone does: npm replaces the files in place', async (t) => {
    const { root, call } = await startInstall(t, 'npm');
    const state = (await call('GET', '/api/state')).json();
    assert.equal(state.updates.install.kind, 'npm', 'the folder is recognised as an npm install');
    const status = (await call('GET', '/status.js')).text;
    assert.match((await call('GET', '/app.js')).text, new RegExp(OLD));

    mergeRelease(root, { commit: false });

    const app = await call('GET', '/app.js');
    assert.match(app.text, new RegExp(OLD), 'the page script is the one the server started with');
    assert.doesNotMatch(app.text, new RegExp(NEW));
    assert.equal((await call('GET', '/status.js')).text, status, 'a file the new version removed is still sent');
    assert.equal((await call('GET', '/added.js')).status, 404, 'a file of the new version is not sent');
    const meta = /<meta name="bulbboard-build" content="([^"]*)"/.exec((await call('GET', '/')).text)?.[1] ?? '';
    assert.ok(!meta.startsWith('9.9.9'), `the page's build is the running one (${meta})`);
    assert.equal((await call('GET', '/api/state')).status, 200);
  });
});

describe('a clone updated with git under its running server', () => {
  it('keeps sending the page it started with, and a state that page can draw', async (t) => {
    const { root, call } = await startInstall(t);
    const before = await call('GET', '/app.js');
    assert.equal(before.status, 200);
    assert.match(before.text, new RegExp(OLD));
    const startedWith = (await call('GET', '/')).text;
    const status = (await call('GET', '/status.js')).text;
    assert.ok(status.length > 0);

    mergeRelease(root);

    const app = await call('GET', '/app.js');
    assert.equal(app.status, 200);
    assert.match(app.text, new RegExp(OLD), 'the page script is the one the server started with');
    assert.doesNotMatch(app.text, new RegExp(NEW));
    assert.equal((await call('GET', '/status.js')).text, status, 'a file the merge removed is still there for the old page');
    assert.equal((await call('GET', '/added.js')).status, 404, 'a file of the new version is not sent');
    const page = (await call('GET', '/')).text;
    assert.equal(page.replace(/<meta name="bulbboard-build"[^>]*>/, ''), startedWith.replace(/<meta name="bulbboard-build"[^>]*>/, ''), 'the same index.html');
    const meta = /<meta name="bulbboard-build" content="([^"]*)"/.exec(page)?.[1] ?? '';
    assert.ok(!meta.startsWith('9.9.9'), `the page's build is the running one, not the disk's (${meta})`);

    const state = await call('GET', '/api/state');
    assert.equal(state.status, 200);
    assert.ok(Array.isArray(state.json().guardrails.items), 'the state keeps the shape the old page reads');
  });

  it('tells the lamp the disk is newer, offers Restart to update, and restarts only on the click', async (t) => {
    const { root, call } = await startInstall(t);
    const quiet = (await call('GET', '/api/state')).json().updates;
    assert.equal(quiet.build.staleSince, null, 'nothing to offer while disk and server agree');
    assert.deepEqual(quiet.restartCuts, []);
    const startedAt = quiet.startedAt as number;

    mergeRelease(root);
    // The page's own request is what looks at the disk, then the lamp reads the state.
    await call('GET', '/');
    const updates = (await call('GET', '/api/state')).json().updates;
    assert.notEqual(updates.build.staleSince, null, 'the lamp has its reason: the disk is newer than what runs');
    assert.equal(updates.build.newer, true);
    assert.equal(updates.build.disk.version, '9.9.9');
    assert.notEqual(updates.build.running.version, '9.9.9', 'the server still runs what it started with');
    assert.equal(updates.progress, null, 'nothing restarts by itself');
    assert.equal(updates.startedAt, startedAt);

    // The click: the existing restart path. Outside the login item it asks the person to restart it themselves.
    const clicked = await call('POST', '/api/actions/updates.restart', {});
    assert.equal(clicked.status, 200, clicked.text);
    assert.equal(clicked.json().updating, true);
    // The job saves the tabs first; the state says where it got to (no sleep: the state itself is waited for).
    let progress: { phase: string; to: string } | null = null;
    for (let tries = 0; tries < 100 && progress?.phase !== 'restart-needed'; tries++) {
      progress = (await call('GET', '/api/state')).json().updates.progress;
      if (progress?.phase !== 'restart-needed') await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(progress?.phase, 'restart-needed');
    assert.equal(progress?.to, updates.build.disk.ahead ? `9.9.9 + ${updates.build.disk.ahead}` : '9.9.9');
  });
});
