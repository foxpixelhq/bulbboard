// npm run demo [-- --serve] [--screenshots]
// Builds the page with made-up data (src/demo.ts) as static files in dist/demo: the GitHub Pages
// site, a way to try Bulbboard without Claude Code, and the source of the README screenshots.

import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { demoState } from '../src/demo.ts';
import { vendorFiles, vendorLicenses, xtermModuleDirs } from '../src/modulesDir.ts';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'dist', 'demo');
const args = new Set(process.argv.slice(2));

const BANNER = `<p class="demo-banner">A demo with made-up data: nothing runs, and nothing leaves your browser.
      <a href="https://github.com/foxpixelhq/bulbboard">Get Bulbboard on GitHub</a></p>`;

/** What a search result says about the demo page: one plain sentence, as the site says it. Indexing is left as it is. */
export const DESCRIPTION = 'A demo of Bulbboard, the board for every Claude Code session, with made-up data that runs in your browser.';

/**
 * The demo waits for demo-state.json behind the loading screen (.status-screen, open from the first frame and
 * covering the page). Under it the page is an empty shell, and the board that is drawn when the state comes
 * pushes everything below it down: layout shift, though nobody sees the page yet. Kept from painting while the
 * screen says "starting", nothing under it can shift; it shows, whole, when the state has come. Hidden, not
 * removed: the page keeps its boxes, so what is drawn is exactly what is drawn without this. Only that first
 * screen: a later one (an update, a restart) lies over a page that is there, and the dialogs the page shows
 * above it, such as the update's progress, must stay visible. The demo's page only.
 */
const FIRST_FRAME = `<style>
      html[data-demo] .status-screen[open][data-kind='starting'] ~ * { visibility: hidden; }
    </style>`;

/**
 * The modules `entry` loads by import … from './x.js', however deep, as paths from `dir` (the entry itself
 * left out). A browser finds them one level at a time, each only once the one above it has arrived; named
 * up front (loadScript) they are asked for together.
 */
async function modulesOf(dir: string, entry: string, seen = new Set<string>([entry])): Promise<string[]> {
  const source = await readFile(path.join(dir, entry), 'utf8');
  const specifiers = [...source.matchAll(/\b(?:import|export)\s[^;'"]*?\bfrom\s*'(\.\/[^']+)'|\bimport\s*'(\.\/[^']+)'/g)].map((m) => m[1] ?? m[2]!);
  for (const specifier of specifiers) {
    const file = path.posix.normalize(path.posix.join(path.posix.dirname(entry), specifier));
    if (seen.has(file)) continue;
    seen.add(file);
    await modulesOf(dir, file, seen);
  }
  return [...seen].slice(1);
}

/** What the head asks for at once: the state demo.js fetches, and the font the loading screen is set in. */
const HEAD_HINTS = [
  // fetch('demo-state.json') is a cors request without credentials: crossorigin makes the hint the same request, so its answer is used, not fetched again.
  '<link rel="preload" href="demo-state.json" as="fetch" crossorigin />',
  '<link rel="preload" href="archivo-latin.woff2" as="font" type="font/woff2" crossorigin />',
].join('\n    ');

/**
 * Starts the page's script (the demo's index.html only), in place of <script type="module" src="app.js">.
 * What the browser can do at first is the loading screen, which is HTML and CSS: it paints once the three
 * stylesheets are in. The script and its ~25 modules (350 KB) asked for at the same moment share the line
 * with them and take the first paint with them, and then run for a long task before anything is drawn. So the
 * page starts the script when the first paint is out (the paint timing says so; 1.5 s at the latest, for a tab
 * that is not shown and so never paints), and asks for the whole graph at once then, as modulepreload links
 * (a browser would find it one level at a time, each module only after the one above it had arrived).
 * demo.js, which app.js loads with import(), is part of the list; the state is asked for by the head.
 */
async function loadScript(dir: string): Promise<string> {
  const app = await readFile(path.join(dir, 'app.js'), 'utf8');
  if (!app.includes("import('./demo.js')")) throw new Error('public/app.js no longer loads demo.js with import(): build-demo.ts and the page disagree.');
  const modules = [...(await modulesOf(dir, 'app.js')), 'demo.js'];
  for (const file of [...modules, 'demo-state.json', 'archivo-latin.woff2']) {
    if (!existsSync(path.join(dir, file))) throw new Error(`${file} is not in the demo build: it cannot be asked for in the head.`);
  }
  return `<script>
      {
        const MODULES = ${JSON.stringify(modules)};
        let started = false;
        const start = () => {
          if (started) return;
          started = true;
          for (const href of MODULES) document.head.append(Object.assign(document.createElement('link'), { rel: 'modulepreload', href }));
          import('./app.js');
        };
        new PerformanceObserver((list, seen) => {
          if (list.getEntriesByName('first-contentful-paint').length) {
            seen.disconnect();
            start();
          }
        }).observe({ type: 'paint', buffered: true });
        setTimeout(start, 1500);
      }
    </script>`;
}

/** Builds into dist/demo, or into `dir` (the page tests build into a scratch folder). */
export async function buildDemo(dir = out): Promise<string> {
  await rm(dir, { recursive: true, force: true });
  await mkdir(path.join(dir, 'vendor'), { recursive: true });
  for (const name of await readdir(path.join(root, 'public'))) {
    // index.html is written below; .d.ts files are types for src/ and the tests, not part of the page.
    if (name !== 'index.html' && !name.endsWith('.d.ts')) await copyFile(path.join(root, 'public', name), path.join(dir, name));
  }
  // Found the way Node finds them, as the server does: a git worktree has no node_modules of its own and
  // uses the main checkout's, a few folders up.
  const modules = xtermModuleDirs(import.meta.url, root);
  for (const [name, file] of Object.entries({ ...vendorFiles(modules), ...vendorLicenses(modules) })) {
    await copyFile(file, path.join(dir, 'vendor', name));
  }
  await writeFile(path.join(dir, 'demo-state.json'), JSON.stringify(demoState(Date.now())));
  const script = await loadScript(dir);
  const page = (await readFile(path.join(root, 'public', 'index.html'), 'utf8'))
    .replace('<html lang="en">', '<html lang="en" data-demo="true">')
    .replace('<title>Bulbboard</title>', `<title>Bulbboard demo</title>\n    <meta name="description" content="${DESCRIPTION}" />\n    ${FIRST_FRAME}`)
    // After the stylesheets, which hold up the first paint and ask first.
    .replace('<script type="module" src="app.js"></script>', `${HEAD_HINTS}\n    ${script}`)
    .replace('<body>', `<body>\n    ${BANNER}`);
  for (const marker of ['data-demo="true"', 'demo-banner', 'name="description"', 'const MODULES', 'rel="preload"']) {
    if (!page.includes(marker)) throw new Error(`public/index.html changed: the demo marker ${marker} did not apply.`);
  }
  await writeFile(path.join(dir, 'index.html'), page);
  await writeFile(path.join(dir, '.nojekyll'), '');
  return dir;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

/** Serves dist/demo (or `dir`) on 127.0.0.1. Only files inside it, by name. */
export function serveDemo(port: number, dir = out): Promise<{ url: string; close: () => void }> {
  const server = createServer(async (req, res) => {
    try {
      // A malformed escape throws here and ends as a 404, not as a crashed server.
      const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
      const file = path.join(dir, pathname === '/' ? 'index.html' : pathname);
      if (!file.startsWith(`${dir}${path.sep}`)) return void res.writeHead(404).end();
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${actual}/`, close: () => server.close() });
    }),
  );
}

export const GOOGLE_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const CHROME = process.env.CHROME ?? GOOGLE_CHROME;

/**
 * The page the screenshots show: the demo's index.html without its banner ("A demo with made-up data …"), so
 * the pictures show the page as a user of a real install sees it. Still the demo (data-demo), which reads
 * demo-state.json. Throws when the banner is not there to take out, so a changed banner cannot slip back in.
 */
export function withoutBanner(page: string): string {
  if (!page.includes(BANNER)) throw new Error('The demo banner is not in the page: build-demo.ts and the page disagree.');
  return page.replace(`\n    ${BANNER}`, '').replace(BANNER, '');
}

/** The banner-free page (withoutBanner) for screenshots, next to index.html. */
const APP = 'app.html';

/** The page at `query`, reached through shot.html, which puts the note away first. */
const through = (query: string) => `shot.html#${query}`;

/** Goes on to the banner-free page with the query after the # (same origin, so the same storage). */
const SHOT = `<!doctype html>
<meta charset="utf-8" />
<script>location.replace('./${APP}' + location.hash.slice(1));</script>
`;

/** The README's pictures and GitHub's social preview, into docs/images: `npm run screenshots` makes them all again. */
export const SHOTS: Array<{ file: string; page: string; size: string; scale?: number }> = [
  // lang=en-US: Chrome on macOS formats dates in the system language, and the README is in English.
  { file: 'dashboard-dark.png', page: through('?lang=en-US&theme=dark'), size: '1440,1000' },
  { file: 'tasks.png', page: through('?lang=en-US&theme=light&view=tasks'), size: '1440,1000' },
  { file: 'inbox.png', page: through('?lang=en-US&theme=light&view=inbox'), size: '1440,1000' },
  { file: 'health.png', page: through('?lang=en-US&theme=dark&view=health'), size: '1440,1000' },
  // Headless Chrome will not make a window narrower than about 500 px, so phones are frames on a page.
  { file: 'phone.png', page: 'phones.html', size: '920,960' },
  // GitHub's social preview: 1280 x 640 and under 1 MB, so at scale 1.
  { file: 'social-preview.png', page: 'social.html', size: '1280,640', scale: 1 },
];

const SOCIAL = `<!doctype html>
<meta charset="utf-8" />
<style>
  /* The page's own copy of Archivo (public/archivo-latin.woff2), as styles.css loads it. */
  @font-face { font-family: 'Archivo'; font-weight: 300 800; font-stretch: 62% 125%; src: url('archivo-latin.woff2') format('woff2'); }
</style>
<style>
  body { margin: 0; width: 1280px; height: 640px; overflow: hidden; display: grid; grid-template-columns: 560px 1fr;
    background: radial-gradient(120% 140% at 0% 0%, #522d60 0%, #1d0f23 65%); font-family: Archivo, sans-serif; color: #fbefe4; }
  .text { padding: 92px 0 0 72px; }
  .lamps { display: flex; gap: 14px; margin-bottom: 36px; }
  .lamps i { width: 30px; height: 30px; border-radius: 50%; }
  h1 { margin: 0; font-size: 60px; font-weight: 800; font-stretch: 125%; color: #ffd38b; letter-spacing: 0.01em; }
  p { margin: 22px 0 0; font-size: 30px; line-height: 1.3; color: #dcc6d4; }
  small { display: block; margin-top: 34px; font-size: 20px; color: #ab8ea3; letter-spacing: 0.04em; }
  .shot { margin: 64px 0 0 0; width: 1440px; height: 1000px; border: 0; border-radius: 18px;
    transform: scale(0.62); transform-origin: top left; box-shadow: 0 30px 80px rgb(0 0 0 / 0.6); }
</style>
<div class="text">
  <div class="lamps">
    <i style="background: radial-gradient(circle at 38% 32%, #fff7e6, #ffd38b 42%, #c8934b)"></i>
    <i style="background: radial-gradient(circle at 38% 32%, #ffeadf, #f2a67b 42%, #c2734b)"></i>
    <i style="background: radial-gradient(circle at 38% 32%, #fff1d6, #e0a95a 45%, #8f6631)"></i>
    <i style="background: radial-gradient(circle at 38% 32%, #ffe6e6, #ff8f8f 45%, #c24e5a)"></i>
  </div>
  <h1>Bulbboard</h1>
  <p>Every Claude Code session<br />on one board.</p>
  <small>LOCAL · OPEN SOURCE · macOS · LINUX</small>
</div>
<div><iframe class="shot" src="./${APP}?lang=en-US&theme=dark"></iframe></div>
`;

/** Two phones side by side: the Board, and the Inbox. */
const PHONES = `<!doctype html>
<meta charset="utf-8" />
<style>
  body { margin: 0; display: flex; gap: 56px; justify-content: center; align-items: center; height: 100vh;
    background: radial-gradient(120% 120% at 50% 0%, #522d60 0%, #1d0f23 70%); }
  iframe { width: 390px; height: 844px; border: 10px solid #0e0611; border-radius: 44px; background: #1d0f23;
    box-shadow: 0 24px 60px rgb(0 0 0 / 0.5); }
</style>
<iframe src="./${APP}?lang=en-US&theme=dark"></iframe>
<iframe src="./${APP}?lang=en-US&theme=dark&view=inbox"></iframe>
`;

/**
 * The pages the screenshots load, by file name, made from the demo's index.html: the banner-free page and the
 * frames around it. Every one of them shows app.html, never the demo's index.html with its banner.
 */
export function screenshotPages(index: string): Record<string, string> {
  return { [APP]: withoutBanner(index), 'shot.html': SHOT, 'phones.html': PHONES, 'social.html': SOCIAL };
}

/**
 * The demo state the screenshots load: the "Hide Team offers" setting on, so the README pictures show the page
 * without the Team section and its entry in the navigation. Only the screenshots get this; the published
 * demo keeps the Team section, so its visitors can see it. Throws when the state has no such setting, so a
 * renamed setting cannot put the Team item back into the pictures unnoticed.
 */
export function screenshotState(state: string): string {
  const parsed = JSON.parse(state);
  if (parsed?.settings?.values?.hideTeamOffers !== 'off') throw new Error('The demo state has no "Hide Team offers" setting that is off: build-demo.ts and the settings disagree.');
  parsed.settings.values.hideTeamOffers = 'on';
  return JSON.stringify(parsed);
}

/** README screenshots with headless Chrome, into docs/images. */
async function screenshots(url: string): Promise<void> {
  const dir = path.join(root, 'docs', 'images');
  await mkdir(dir, { recursive: true });
  const pages = screenshotPages(await readFile(path.join(out, 'index.html'), 'utf8'));
  for (const [name, text] of Object.entries(pages)) await writeFile(path.join(out, name), text);
  // The pictures load a state with Team offers hidden; the demo's own state is put back when they are taken.
  const stateFile = path.join(out, 'demo-state.json');
  const demoStateText = await readFile(stateFile, 'utf8');
  await writeFile(stateFile, screenshotState(demoStateText));
  try {
    await takeScreenshots(url, dir);
  } finally {
    await writeFile(stateFile, demoStateText);
  }
}

async function takeScreenshots(url: string, dir: string): Promise<void> {
  for (const shot of SHOTS) {
    await new Promise<void>((resolve, reject) =>
      execFile(
        CHROME,
        [
          '--headless=new',
          '--hide-scrollbars',

          `--force-device-scale-factor=${shot.scale ?? 2}`,
          `--window-size=${shot.size}`,
          '--virtual-time-budget=6000',
          // Lamps stand still instead of being caught halfway through a pulse.
          '--force-prefers-reduced-motion',
          `--screenshot=${path.join(dir, shot.file)}`,
          `${url}${shot.page}`,
        ],
        (err) => (err ? reject(err) : resolve()),
      ),
    );
    console.log(`docs/images/${shot.file}`);
  }
}

// Run as a script (npm run demo). The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const dir = await buildDemo();
  console.log(`Built ${path.relative(root, dir)}.`);
  if (args.has('--screenshots')) {
    const server = await serveDemo(0);
    try {
      await screenshots(server.url);
    } finally {
      server.close();
      // The frame pages are for screenshots only, not for the published demo.
      for (const name of ['phones.html', 'social.html', 'shot.html', APP]) await rm(path.join(out, name), { force: true });
    }
  }
  if (args.has('--serve')) {
    const { url } = await serveDemo(Number(process.env.PORT ?? 4749));
    console.log(`Demo at ${url} (Ctrl+C to stop).`);
  }
}
