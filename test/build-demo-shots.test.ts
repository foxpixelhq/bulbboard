// The README screenshots (npm run screenshots, scripts/build-demo.ts) show the page as a user of a real install
// sees it: the demo's page without its banner ("A demo with made-up data … Get Bulbboard on GitHub"). Checked on
// the pages the screenshots load, built from a real demo build; no Chrome needed. They also leave out the Team
// section: the "Hide Team offers" setting is on in the state they load, and only in that one. The last describe is
// the demo page's head (was demo-load.test.ts, before its Chrome half moved to test/e2e/demo-load.spec.ts): what the
// built index.html tells the browser so the page loads fast and steady.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DESCRIPTION, SHOTS, buildDemo, screenshotPages, screenshotState, withoutBanner } from '../scripts/build-demo.ts';

describe('npm run screenshots: the pages it loads', () => {
  it('shows the demo page without its banner, still as the demo, and every picture goes through it', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-shots-'));
    try {
      const index = await readFile(path.join(await buildDemo(path.join(dir, 'demo')), 'index.html'), 'utf8');
      assert.match(index, /class="demo-banner"/, 'the published demo keeps its banner');
      const pages = screenshotPages(index);
      const app = pages['app.html']!;
      // The banner's own words: the head's description says "made-up data" too, and is no part of the picture.
      assert.doesNotMatch(app, /demo-banner|Get Bulbboard on GitHub|nothing runs, and nothing leaves/);
      assert.match(app, /data-demo="true"/, 'still the demo, which reads demo-state.json');
      assert.ok(index.length - app.length < 300, 'only the banner is taken out');

      // shot.html goes on to app.html; the frame pages hold app.html, never the page with the banner.
      assert.match(pages['shot.html']!, /location\.replace\('\.\/app\.html' \+ location\.hash\.slice\(1\)\)/);
      for (const name of ['phones.html', 'social.html']) {
        const frames = [...pages[name]!.matchAll(/<iframe[^>]* src="([^"]+)"/g)].map((m) => m[1]!);
        assert.ok(frames.length > 0, `${name} has frames`);
        for (const src of frames) assert.match(src, /^\.\/app\.html\?/, `${name}: ${src}`);
      }
      for (const shot of SHOTS) assert.match(shot.page, /^(shot\.html#\?|phones\.html$|social\.html$)/, shot.file);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a page whose banner it cannot find, instead of leaving it in the pictures', () => {
    assert.throws(() => withoutBanner('<html lang="en" data-demo="true"><body><p class="demo-banner">Other words</p></body></html>'), /demo banner is not in the page/);
  });
});

describe('npm run screenshots: the state it loads', () => {
  it('has Hide Team offers on for the pictures, and nothing else changed, while the published demo keeps it off', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-shots-'));
    try {
      const state = await readFile(path.join(await buildDemo(path.join(dir, 'demo')), 'demo-state.json'), 'utf8');
      const published = JSON.parse(state);
      assert.equal(published.settings.values.hideTeamOffers, 'off', 'the published demo shows the Team section');
      const shots = JSON.parse(screenshotState(state));
      assert.equal(shots.settings.values.hideTeamOffers, 'on', 'the pictures do not');
      shots.settings.values.hideTeamOffers = 'off';
      assert.deepEqual(shots, published, 'only that setting differs');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a state that has no such setting, instead of putting the Team item back into the pictures', () => {
    assert.throws(() => screenshotState('{"settings":{"values":{}}}'), /no "Hide Team offers" setting/);
    assert.throws(() => screenshotState('{}'), /no "Hide Team offers" setting/);
  });
});

const root = path.resolve(import.meta.dirname, '..');

/** Every module app.js loads by `from './x.js'`, however deep, in the order found; the test's own walk, not the build's. */
async function importedBy(entry: string, dir: string, seen = new Set<string>()): Promise<string[]> {
  if (seen.has(entry)) return [];
  seen.add(entry);
  const source = await readFile(path.join(dir, entry), 'utf8');
  const found = [...source.matchAll(/^(?:import|export)\b[^'"\n]*\bfrom\s*'(\.\/[^']+)'/gm)].map((m) => path.posix.normalize(path.posix.join(path.posix.dirname(entry), m[1]!)));
  for (const next of found) await importedBy(next, dir, seen);
  return [...seen].filter((f) => f !== 'app.js');
}

describe('the demo page: what the head tells the browser (bulbboard.com/demo/)', () => {
  let dir = '';
  let index = '';
  let head = '';

  before(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'bulbboard-demo-load-'));
    await buildDemo(path.join(dir, 'demo'));
    index = await readFile(path.join(dir, 'demo', 'index.html'), 'utf8');
    head = index.slice(index.indexOf('<head>'), index.indexOf('</head>'));
  });

  after(() => rm(dir, { recursive: true, force: true }));

  it('has one plain sentence as its description, in the head', () => {
    const tags = [...head.matchAll(/<meta name="description" content="([^"]*)"/g)];
    assert.equal(tags.length, 1);
    assert.equal(tags[0]![1], DESCRIPTION);
    assert.match(DESCRIPTION, /^[^.]+\.$/, 'one sentence');
    assert.match(DESCRIPTION, /made-up data/);
    assert.match(DESCRIPTION, /in your browser/);
    assert.ok(DESCRIPTION.length >= 50 && DESCRIPTION.length <= 160, 'a length a search result shows whole');
    assert.doesNotMatch(index, /name="robots"/, 'indexing is left as it was');
  });

  it('names every module of the graph, and the demo, for the script that starts the page, not for the head', async () => {
    const wanted = [...(await importedBy('app.js', path.join(dir, 'demo'))), 'demo.js'];
    assert.ok(wanted.length >= 20, `about 25 modules: ${wanted.length}`);
    const named = JSON.parse(/const MODULES = (\[[^\]]*\]);/.exec(index)![1]!) as string[];
    assert.deepEqual([...named].sort(), [...wanted].sort());
    for (const file of named) assert.ok(existsSync(path.join(dir, 'demo', file)), `${file} is in the build`);
    // Asked for in the head they would take the loading screen's first paint with them (see loadScript in build-demo.ts).
    assert.doesNotMatch(head, /rel="modulepreload"/);
    assert.doesNotMatch(index, /<script type="module" src="app\.js">/, 'the script is started by the page, after the first paint');
    assert.match(index, /import\('\.\/app\.js'\)/);
    assert.match(index, /getEntriesByName\('first-contentful-paint'\)/);
    assert.match(index, /setTimeout\(start, 1500\)/, 'a tab that is not shown never paints: the page starts anyway');
  });

  it('starts the fetch of demo-state.json and the font the first screen is set in, and keeps what is under the loading screen from painting, in the demo’s page only', async () => {
    // A fetch() with no options is a cors request without credentials: the hint needs crossorigin to be the same request, or it is fetched twice.
    assert.match(head, /<link rel="preload" href="demo-state\.json" as="fetch" crossorigin \/>/);
    assert.match(head, /<link rel="preload" href="archivo-latin\.woff2" as="font" type="font\/woff2" crossorigin \/>/);
    assert.match(head, /<style>[^<]*html\[data-demo\] \.status-screen\[open\]\[data-kind='starting'\] ~ \* \{ visibility: hidden; \}[^<]*<\/style>/);
    const real = await readFile(path.join(root, 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(real, /modulepreload|rel="preload"|name="description"|visibility: hidden/, 'the real app’s page is as it was');
  });
});
