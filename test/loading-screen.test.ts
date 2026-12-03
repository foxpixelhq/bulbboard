// The Mac app's loading screen (public/loading.html, loading.js; mac/Bulbboard.swift): shown from the package's
// own files while Bulbboard's server starts. Two sides:
//  - the files: the screen is the page's status screen (the same dialog as index.html), and everything it loads
//    is a flat file of public/ that the app's scheme handler hands out, so it needs no network and no server;
//  - the app: the "Loading screen" block of the Swift file is compiled as it is, and asked which files it hands
//    out (never one outside public/'s flat files) and what address it opens for each of its words.
// The rest of the Swift (the window, the web view) is covered by `swiftc -typecheck` and by looking at the app.
// The browser side (the map, the words, reduced motion) is test/visual/status.spec.ts. Without swiftc (Linux)
// the second part is skipped, and the gate's CI on a Mac has it.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = path.join(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const dialogOf = (html: string) => /<dialog class="status-screen"[\s\S]*?<\/dialog>/.exec(html)?.[0];

/** What src/server.ts and the app's scheme handler send from public/: a flat file with one of these extensions. */
const SERVED = /^[A-Za-z0-9_-]+\.(html|js|css|svg|woff2)$/;

/** Every file the loading screen loads, found as a browser finds them: links, scripts, imports, fonts. */
function loadedBy(start: string): string[] {
  const found = new Set<string>([start]);
  const queue = [start];
  while (queue.length) {
    const file = queue.pop()!;
    const text = readFileSync(path.join(PUBLIC, file), 'utf8');
    const refs: string[] = [];
    if (file.endsWith('.html')) refs.push(...[...text.matchAll(/\b(?:href|src)="([^"]+)"/g)].map((m) => m[1]!));
    if (file.endsWith('.js')) refs.push(...[...text.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;'"]*?from\s*'([^']+)'/g)].map((m) => m[1]!), ...[...text.matchAll(/\bimport\s*'([^']+)'/g)].map((m) => m[1]!));
    if (file.endsWith('.css')) refs.push(...[...text.matchAll(/url\(\s*['"]?([^'")\s]+)['"]?\s*\)/g)].map((m) => m[1]!).filter((u) => !u.startsWith('data:') && !u.startsWith('#')));
    for (const ref of refs) {
      const name = ref.replace(/^\.\//, '');
      assert.match(name, SERVED, `${file} loads ${ref}: not a flat file the app hands out (and not the network)`);
      assert.ok(existsSync(path.join(PUBLIC, name)), `${file} loads ${ref}, which is not in public/`);
      if (!found.has(name)) {
        found.add(name);
        queue.push(name);
      }
    }
  }
  return [...found];
}

describe('the loading screen: its files', () => {
  it('is the status screen of the page, and loads only flat files of public/', () => {
    assert.equal(dialogOf(read('public/loading.html')), dialogOf(read('public/index.html')), 'the same dialog as the page: one screen, two places');
    const loaded = loadedBy('loading.html');
    for (const needed of ['loading.js', 'status.js', 'exchange.js', 'world.js', 'styles.css', 'palette.css']) assert.ok(loaded.includes(needed), `${needed} is loaded`);
    assert.ok(!loaded.includes('app.js'), 'it never loads the page itself, whose poll needs the server');
    assert.ok(loaded.every((name) => SERVED.test(name)));
    assert.ok(readdirSync(PUBLIC).includes('loading.html'));
  });
});

const swiftc = ['/usr/bin/swiftc', '/usr/local/bin/swiftc'].find((p) => existsSync(p)) ?? null;
const skip = swiftc && process.platform === 'darwin' ? false : 'no swiftc here';

describe('mac app: the loading screen', { skip }, () => {
  let dir = '';
  let binary = '';

  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'bbl-'));
    const swift = read('mac/Bulbboard.swift');
    const start = swift.indexOf('// Loading screen: begin');
    const end = swift.indexOf('// Loading screen: end');
    assert.ok(start > 0 && end > start, 'mac/Bulbboard.swift has the Loading screen block');
    // `file <path>`: the type of the file the app hands out for that path in /public, or "nil".
    // `url <screen> <title> <detail>`: the address the app opens for those words.
    writeFileSync(
      path.join(dir, 'main.swift'),
      `import Foundation\n${swift.slice(start, end)}\n` +
        'let a = CommandLine.arguments\n' +
        'let folder = URL(fileURLWithPath: "/public", isDirectory: true)\n' +
        'if a[1] == "file" {\n' +
        '  for path in a.dropFirst(2) { print(packageFile(in: folder, path: path).map { "\\($0.url.path) \\($0.type)" } ?? "nil") }\n' +
        '} else {\n' +
        '  var i = 2\n' +
        '  while i + 2 < a.count {\n' +
        '    print(loadingScreenURL(Screen(rawValue: a[i])!, title: a[i + 1].isEmpty ? nil : a[i + 1], detail: a[i + 2].isEmpty ? nil : a[i + 2])?.absoluteString ?? "nil")\n' +
        '    i += 3\n' +
        '  }\n' +
        '}\n',
    );
    binary = path.join(dir, 'loading');
    const tmp = path.join(dir, 'swift-tmp');
    mkdirSync(tmp);
    await run(swiftc!, ['-o', binary, path.join(dir, 'main.swift')], { timeout: 180_000, env: { ...process.env, TMPDIR: tmp } });
  });

  after(() => rmSync(dir, { recursive: true, force: true }));

  it('hands out a flat file of public/ by its type, and nothing that climbs out of it or is not a page file', async () => {
    const rows: Array<[path: string, answer: string]> = [
      ['/loading.html', '/public/loading.html text/html; charset=utf-8'],
      ['/loading.js', '/public/loading.js text/javascript; charset=utf-8'],
      ['/styles.css', '/public/styles.css text/css; charset=utf-8'],
      ['/archivo-latin.woff2', '/public/archivo-latin.woff2 font/woff2'],
      ['/favicon.svg', '/public/favicon.svg image/svg+xml'],
      ['/../package.json', 'nil'],
      ['/vendor/xterm.css', 'nil'],
      ['/.hidden.js', 'nil'],
      ['/notes.txt', 'nil'],
      ['/', 'nil'],
    ];
    // One run of the program for all of them: a Swift program that links WebKit's neighbours starts slowly under load.
    const loaded = loadedBy('loading.html');
    const { stdout } = await run(binary, ['file', ...rows.map(([file]) => file), ...loaded.map((name) => `/${name}`)], { timeout: 120_000 });
    const lines = stdout.trim().split('\n');
    rows.forEach(([file, answer], i) => assert.equal(lines[i], answer, file));
    // Every file the loading screen loads is one the app hands out.
    loaded.forEach((name, i) => assert.notEqual(lines[rows.length + i], 'nil', `${name} is handed out`));
  });

  it('opens the loading screen with its words in the address, which loading.js reads', async () => {
    const rows: Array<[screen: string, title: string, detail: string]> = [
      ['starting', '', 'Starting Bulbboard…'],
      ['offline', 'Bulbboard isn’t running', 'A & B <c> = “d”, 100% ok?'],
      ['error', 'Bulbboard did not start', ''],
    ];
    const { stdout } = await run(binary, ['url', ...rows.flat()], { timeout: 120_000 });
    const lines = stdout.trim().split('\n');
    assert.equal(lines.length, rows.length);
    for (const [i, [screen, title, detail]] of rows.entries()) {
      const url = new URL(lines[i]!);
      assert.equal(`${url.protocol}//${url.host}${url.pathname}`, 'bulbboard-app://page/loading.html');
      assert.equal(url.searchParams.get('kind'), screen);
      assert.equal(url.searchParams.get('title'), title || null);
      assert.equal(url.searchParams.get('detail'), detail || null);
    }
    // The app loads this screen, and not its plain words, while the server starts and when it will not.
    const swift = read('mac/Bulbboard.swift');
    assert.match(swift, /config\.setURLSchemeHandler\(PackageFiles\(\), forURLScheme: packageScheme\)/);
    assert.match(swift, /showMessage\(\.starting, detail: "Starting Bulbboard…"\)\n\s+Task \{ await connect\(intent\) \}/);
    assert.match(read('public/loading.js'), /new URLSearchParams\(location\.search\)/);
  });
});
