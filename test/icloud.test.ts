import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { OWN_FILES, runCheckup } from '../src/checkup.ts';
import { ICLOUD_HINT, evictedFiles, lampStyles, unreadablePage, unreadableReason, warnIfEvicted } from '../src/icloud.ts';
import type { Runner } from '../src/run.ts';
import { createServer } from '../src/server.ts';
import { type StateInputs, buildState } from '../src/state.ts';
import { noSessions, result, scratch } from './helpers.ts';

const ROOT = '/Users/dev/Documents/bulbboard';

// What `find <folders> -flags +dataless -type f -print` printed when iCloud Drive with
// Optimize Mac Storage had moved almost every file of Bulbboard's folder out of the Mac.
const EVICTED = [`${ROOT}/public/index.html`, `${ROOT}/public/app.js`, `${ROOT}/src/main.ts`, `${ROOT}/node_modules/ws/index.js`].join('\n') + '\n';

/** A find that prints `stdout` and records what it was asked. */
function fakeFind(stdout: string, extra: Parameters<typeof result>[0] = {}) {
  const calls: string[][] = [];
  const run: Runner = async (command, args) => {
    calls.push([command, ...args]);
    return result({ stdout, ...extra });
  };
  return { run, calls };
}

describe('evictedFiles', () => {
  it("lists the files iCloud moved out of Bulbboard's folder, reading only metadata", async () => {
    const { run, calls } = fakeFind(EVICTED);
    const found = await evictedFiles(ROOT, run, 1000, 'darwin');
    assert.deepEqual(found, { count: 4, examples: ['public/index.html', 'public/app.js', 'src/main.ts'] });
    assert.deepEqual(calls[0], [
      'find',
      ...['package.json', 'bin', 'src', 'lib', 'public', 'node_modules'].map((p) => path.join(ROOT, p)),
      '-flags',
      '+dataless',
      '-type',
      'f',
      '-print',
    ]);
  });

  it('finds nothing in a folder that is all on this Mac, a missing folder included; off macOS it does not look', async () => {
    assert.deepEqual(await evictedFiles(ROOT, fakeFind('').run, 1000, 'darwin'), { count: 0, examples: [] });
    const missingBin = fakeFind('', { code: 1, stderr: `find: ${ROOT}/bin: No such file or directory\n` });
    assert.deepEqual(await evictedFiles(ROOT, missingBin.run, 1000, 'darwin'), { count: 0, examples: [] });
    // A clone has no lib/ and a package has no src/: whichever is not there is not a complaint.
    const missingCode = fakeFind('', { code: 1, stderr: `find: ${ROOT}/lib: No such file or directory\n` });
    assert.deepEqual(await evictedFiles(ROOT, missingCode.run, 1000, 'darwin'), { count: 0, examples: [] });
    const elsewhere = fakeFind(EVICTED);
    for (const os of ['linux', 'win32', 'freebsd'] as const) assert.deepEqual(await evictedFiles(ROOT, elsewhere.run, 1000, os), { count: 0, examples: [] }, os);
    assert.equal(elsewhere.calls.length, 0);
  });

  it('cannot tell when find could not look or did not finish', async () => {
    const blocked = fakeFind('', { code: 1, stderr: `find: ${ROOT}/src: Operation not permitted\n` });
    assert.equal(await evictedFiles(ROOT, blocked.run, 1000, 'darwin'), null);
    assert.equal(await evictedFiles(ROOT, fakeFind('', { code: null, timedOut: true }).run, 1000, 'darwin'), null);
  });
});

describe('why a page file cannot be read', () => {
  const eperm = Object.assign(new Error('operation not permitted'), { code: 'EPERM' });

  it('names iCloud and says what to do, when files were moved to the cloud', async () => {
    const reason = await unreadableReason(`${ROOT}/public/index.html`, eperm, ROOT, fakeFind(EVICTED).run, 'darwin');
    assert.match(reason, /^iCloud Drive moved 4 files of Bulbboard out of this Mac \(.+bulbboard, public\/index\.html, public\/app\.js, src\/main\.ts and more\)\./);
    assert.match(reason, /cannot download them/);
    assert.ok(reason.endsWith(ICLOUD_HINT));
    assert.match(ICLOUD_HINT, /Turn off Optimize Mac Storage/);
    assert.match(ICLOUD_HINT, /Finder and choose Download Now/);
  });

  it('names macOS privacy when nothing is in the cloud but reading was refused, else the bare error', async () => {
    const privacy = await unreadableReason(`${ROOT}/public/index.html`, eperm, ROOT, fakeFind('').run, 'darwin');
    assert.match(privacy, /^macOS did not let Bulbboard read .+index\.html \(EPERM\)\. Allow node in System Settings › Privacy & Security/);
    const other = await unreadableReason(`${ROOT}/public/app.js`, Object.assign(new Error('x'), { code: 'EIO' }), ROOT, fakeFind('').run, 'darwin');
    assert.equal(other, `Bulbboard could not read ${ROOT}/public/app.js (EIO).`);
  });

  it('is a page of its own, the reason escaped', () => {
    const page = unreadablePage('Moved <public/app.js> & more');
    assert.match(page, /^<!doctype html>/);
    assert.match(page, /<h1>Bulbboard cannot load its page<\/h1>\n<p class="detail">Moved &#60;public\/app\.js&#62; &#38; more<\/p>/);
    // The status screen's look on its own: no script, no stylesheet, a link to help.
    assert.doesNotMatch(page, /<script|<link/);
    // Its lamps are the component's (docs/lamps.md), the Calling look of docs/features.md: small lamps from lamp()'s markup,
    // drawn by the palette and the lamp block of the page's own files, carried inline, never a copy of them.
    const read = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
    assert.ok(page.includes(read('palette.css')), 'the whole palette is in the page: the lamp tokens, its looks, both themes');
    assert.ok(page.includes(/\/\* lamp block: begin \*\/[\s\S]*?\/\* lamp block: end \*\//.exec(read('styles.css'))![0]), 'and the lamp block of styles.css, the pulse and reduced motion with it');
    assert.doesNotMatch(page, /<i>|<i /, 'no lamp of its own');
    assert.equal(page.split('<span class="lamp small" data-state="waiting" aria-hidden="true"></span>').length - 1, 16 * 5, 'a board of small Calling lamps as lamp() writes them; the title says why');
    assert.match(page, /\.board \{ --pitch: calc\(var\(--lamp-outer-small\) \+ 6px\)/, 'its pitch is the small lamp’s outer size and 6 px, as the status screen’s board');
    assert.match(page, /<a href="https:\/\/github\.com\/foxpixelhq\/bulbboard\/blob\/main\/docs\/macos-folders\.md"[^>]*>How to fix it<\/a>/);
    // The help link opens elsewhere; the page loads nothing.
    assert.doesNotMatch(page.replace(/<a href="[^"]*"/, '<a'), /<script|src=|href=/, 'it loads nothing that could be missing too');
  });

  it('is written to the server log at startup, only when something was moved', async () => {
    const lines: string[] = [];
    await warnIfEvicted(ROOT, fakeFind('').run, (line) => lines.push(line), 'darwin');
    assert.equal(lines.length, 0);
    await warnIfEvicted(ROOT, fakeFind(EVICTED).run, (line) => lines.push(line), 'darwin');
    assert.equal(lines.length, 1);
    assert.match(lines[0]!, /^iCloud Drive moved 4 files of Bulbboard/);
  });

  it('says nothing and blames no iCloud off macOS, whatever find prints', async () => {
    for (const os of ['linux', 'win32', 'freebsd'] as const) {
      const lines: string[] = [];
      await warnIfEvicted(ROOT, fakeFind(EVICTED).run, (line) => lines.push(line), os);
      assert.deepEqual(lines, [], os);
      const reason = await unreadableReason(`${ROOT}/public/index.html`, eperm, ROOT, fakeFind(EVICTED).run, os);
      assert.ok(!reason.includes('iCloud Drive moved'), `${os}: ${reason}`);
    }
  });
});

describe('the page when its files cannot be read', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-icloud-'));
  const publicDir = path.join(dir, 'public');
  const modulesDir = path.join(dir, 'node_modules');
  const explained: Array<{ file: string; code: string | undefined }> = [];
  const server = createServer({
    token: 'test-token-0123456789',
    publicDir,
    modulesDir,
    getState: () => ({}) as never,
    getSessions: noSessions,
    operator: () => 'Ada',
    refresh: () => true,
    actions: {},
    connectTerminal: () => false,
    explainUnreadable: async (file, error) => {
      explained.push({ file: path.relative(dir, file), code: (error as NodeJS.ErrnoException).code });
      return 'iCloud Drive moved 7 files of Bulbboard out of this Mac. Turn off Optimize Mac Storage.';
    },
  });
  let port = 0;
  const get = (pathname: string): Promise<{ status: number; type: string; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path: pathname, headers: { host: `127.0.0.1:${port}` } }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, type: String(res.headers['content-type']), body }));
      });
      req.on('error', reject);
      req.end();
    });

  before(async () => {
    mkdirSync(publicDir);
    for (const name of ['index.html', 'app.js', 'styles.css']) writeFileSync(path.join(publicDir, name), `/* ${name} */`);
    for (const file of ['xterm/lib/xterm.mjs', 'xterm/css/xterm.css', 'addon-fit/lib/addon-fit.mjs']) {
      mkdirSync(path.dirname(path.join(modulesDir, '@xterm', file)), { recursive: true });
      writeFileSync(path.join(modulesDir, '@xterm', file), '');
    }
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
    chmodSync(path.join(publicDir, 'app.js'), 0o644);
    rmSync(dir, { recursive: true, force: true });
  });

  it('says why instead of a bare {"error":"Not found"}, also when only a file the page loads is unreadable', async () => {
    assert.equal((await get('/')).status, 200);
    chmodSync(path.join(publicDir, 'app.js'), 0o000);

    const page = await get('/');
    assert.equal(page.status, 503);
    assert.match(page.type, /^text\/html/);
    assert.doesNotMatch(page.body, /"error"/);
    assert.match(page.body, /Bulbboard cannot load its page[\s\S]*iCloud Drive moved 7 files[\s\S]*Turn off Optimize Mac Storage/);
    assert.deepEqual(explained.at(-1), { file: 'public/app.js', code: 'EACCES' });

    const script = await get('/app.js');
    assert.equal(script.status, 503);
    assert.match(script.type, /^text\/plain/);
    assert.match(script.body, /^iCloud Drive moved 7 files/);

    assert.deepEqual([(await get('/missing.js')).status, (await get('/missing.js')).body], [404, '{"error":"Not found"}'], 'a file that is not there is still Not found');
    chmodSync(path.join(publicDir, 'app.js'), 0o644);
    assert.equal((await get('/')).status, 200);
  });

  it('serves a frozen page (an update in progress) from its copies, even when a file on disk cannot be read', async () => {
    const frozen = createServer({
      token: 'test-token-0123456789',
      publicDir,
      modulesDir,
      getState: () => ({}) as never,
      getSessions: noSessions,
      operator: () => 'Ada',
      refresh: () => true,
      actions: {},
      connectTerminal: () => false,
      readStatic: async (file) => Buffer.from(`frozen ${path.basename(file)}`),
      explainUnreadable: async () => 'should not be asked',
    });
    await new Promise<void>((resolve) => frozen.listen(0, '127.0.0.1', resolve));
    const before = port;
    port = (frozen.address() as AddressInfo).port;
    try {
      chmodSync(path.join(publicDir, 'app.js'), 0o000);
      assert.deepEqual(await get('/'), { status: 200, type: 'text/html; charset=utf-8', body: 'frozen index.html' });
      assert.equal((await get('/app.js')).body, 'frozen app.js');
    } finally {
      chmodSync(path.join(publicDir, 'app.js'), 0o644);
      port = before;
      frozen.closeAllConnections();
      frozen.close();
    }
  });
});

describe('the checkup on iCloud', () => {
  const help =
    'Usage: claude\n  --bg\n  --resume\n  -n, --name <name>\n  --model <model>\n  --effort <level>\nCommands:\n  agents\n  attach\n  logs\n  stop\n  rm\n  mcp\n';
  const runner = (findOut: string): Runner => async (command, args) =>
    command === 'find' ? result({ stdout: findOut }) : args[0] === '--version' ? result({ stdout: '2.1.400' }) : args[0] === '--help' ? result({ stdout: help }) : result({ stdout: '[]' });

  it("checks Bulbboard's own folder, and the page shows a failure on Health, not as a Claude Code change", async () => {
    const report = await runCheckup({ run: runner(process.platform === 'darwin' ? EVICTED : ''), timeoutMs: 1000, limits: null, transcripts: null, installDir: ROOT });
    const own = report.checks.find((c) => c.surface === OWN_FILES);
    if (process.platform !== 'darwin') return assert.equal(own?.ok, true);
    assert.equal(own?.ok, false);
    assert.match(own!.detail, /^iCloud Drive moved 4 files of Bulbboard[\s\S]*Turn off Optimize Mac Storage/);

    const state = buildState(inputs(report));
    assert.ok(state.warnings.includes(own!.detail), 'listed on Health');
    assert.equal(state.needsYou.find((n) => n.kind === 'checkup' && n.failed.includes(OWN_FILES)), undefined);

    const clean = await runCheckup({ run: runner(''), timeoutMs: 1000, limits: null, transcripts: null, installDir: ROOT });
    assert.deepEqual(clean.checks.find((c) => c.surface === OWN_FILES), { surface: OWN_FILES, ok: true, detail: 'All on this Mac.' });
  });
});

function inputs(checkup: StateInputs['checkup']): StateInputs {
  const snap = <T>(data: T) => ({ data, updatedAt: 1, attemptedAt: 1, error: null, running: false });
  return {
    roots: [],
    repos: snap([]),
    hiddenRepos: [],
    sessions: snap({ sessions: [], skipped: 0 }),
    mcp: snap({ servers: [], unparsed: [] }),
    findings: snap(null),
    tokensSource: snap(null),
    packages: {} as never,
    orchestratorDir: '/home/dev/.config/bulbboard/orchestrator',
    terminals: [],
    fleet: { maxBackground: 4, busy: false },
    limits: { fiveHour: null, sevenDay: null, readAt: null },
    pause: { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false },
    settings: { values: { pauseAtFiveHour: 90, pauseAtWeek: 90 }, restartNeeded: [], specs: [] } as unknown as StateInputs['settings'],
    setup: null,
    checkup,
    tokens: null,
    guardrails: { file: '', max: 40, items: [] },
    operator: 'Ada',
  } as StateInputs;
}

describe('the lamps of the page that cannot load', () => {
  it('are read from the page’s own files, kept once read, and left out (the reason still said) where there are none', (t) => {
    const dir = scratch(t, 'icloud-lamps');
    const files = { palette: path.join(dir, 'palette.css'), styles: path.join(dir, 'styles.css') };
    assert.equal(lampStyles(dir), '', 'no files: no lamps, no error');
    assert.match(unreadablePage('why', lampStyles(dir)), /<h1>Bulbboard cannot load its page<\/h1>/, 'the page is still there');
    writeFileSync(files.palette, ':root { --lamp-size-small: 12px; }');
    writeFileSync(files.styles, '.x { color: red; }\n/* lamp block: begin */.lamp { --size: 1px; }/* lamp block: end */\n.y { color: blue; }');
    const css = lampStyles(dir);
    assert.equal(css, ':root { --lamp-size-small: 12px; }\n/* lamp block: begin */.lamp { --size: 1px; }/* lamp block: end */', 'the palette and the lamp block, nothing else of styles.css');
    rmSync(files.palette);
    rmSync(files.styles);
    assert.equal(lampStyles(dir), css, 'a file that iCloud moved away later is no loss');
    assert.ok(unreadablePage('why', css).includes(css), 'the page carries what was read');
  });
});
