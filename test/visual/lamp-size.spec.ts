// The lamp component, measured from pixels (its sizes are docs/lamps.md and the --lamp-* tokens of public/palette.css).
// Every lamp is the same size, whatever its state (idle, waiting, at plan limit and
// no session looked smaller than the rest; every lamp has four looks and no more, busy, waiting, failed and
// quiet, which is what data-state holds; a bare lamp is the quiet one). Each state at each size, in both themes, is drawn on a plain
// grey, screenshot at 4x and measured by its pixels: the visible lamp, ring included, must be as wide and
// as tall as the others, within 0.5 px. The glow of a lit lamp is taken away first (it fades out past the
// lamp and is no part of its size). Its own spec, so it can run alone:
//   npx playwright test test/visual/lamp-size.spec.ts
// Second test: at each size, each state, both themes, device pixel ratio 1 and 2, the face and the ring are concentric
// (at most 0.5 px apart) and the ring is as thick at 8 angles as at any other; WebKit checks the small and the tiny lamp alone.
// Third: the same measure of the lamps where they stand on the page (the rail's Health dot, the version chip, a repo's
// worktree and shells lamps, the Tasks legend, the Now strip, the loading screen), the rest of the page hidden, moved 0,
// 0.25, 0.5 and 0.75 CSS px in the layout (at 2x: 0, 0.5, 1 and 1.5 device px), in both engines (WebKit: PW_WEBKIT=lamp-size.spec.ts).
import { type Page, expect, test } from '@playwright/test';
import { demoSession } from '../../src/demo.ts';
import { type Fixture, NOW, exchange, fixture } from './fixtures.ts';
import { openPage } from './harness.ts';

const STATES = ['', 'busy', 'waiting', 'quiet'] as const;
/** The sizes in use: the normal lamp, the small one, the tiny one (a view's dot in the nav), and the normal lamp at 14 px (the Now strip's call on a phone). */
const SIZES = [
  { name: 'normal', classes: 'lamp', style: '' },
  { name: 'small', classes: 'lamp small', style: '' },
  { name: 'tiny', classes: 'lamp tiny', style: '' },
  { name: '14 px', classes: 'lamp', style: '--size: 14px' },
] as const;
const SCALE = 4;
const CELL = 48;
const TOLERANCE = 0.5;

test.use({ deviceScaleFactor: SCALE });

interface Drawn {
  size: string;
  state: string;
  width: number;
  height: number;
}

/** Draws each state at each size in a cell on grey over the page, and measures what is drawn. */
async function measure(page: Page): Promise<Drawn[]> {
  await page.evaluate(
    ({ states, sizes, cell }) => {
      document.getElementById('lamp-gallery')?.remove();
      const gallery = document.createElement('div');
      gallery.id = 'lamp-gallery';
      gallery.style.cssText = `position:fixed;left:0;top:0;z-index:99999;display:grid;grid-template-columns:repeat(${states.length},${cell}px);background:#808080`;
      for (const size of sizes) {
        for (const state of states) {
          const box = document.createElement('div');
          box.style.cssText = `width:${cell}px;height:${cell}px;display:grid;place-items:center;background:#808080`;
          const lamp = document.createElement('span');
          lamp.className = size.classes;
          if (size.style) lamp.setAttribute('style', size.style);
          if (state) lamp.dataset.state = state;
          box.append(lamp);
          gallery.append(box);
        }
      }
      document.body.append(gallery);
      // No glow: a blurred shadow fades out past the lamp and is not its size. The rings (no blur) stay.
      for (const el of gallery.querySelectorAll<HTMLElement>('.lamp')) {
        const shadows: string[] = [];
        let depth = 0;
        let part = '';
        for (const ch of getComputedStyle(el).boxShadow) {
          if (ch === '(') depth++;
          if (ch === ')') depth--;
          if (ch === ',' && depth === 0) {
            shadows.push(part.trim());
            part = '';
          } else part += ch;
        }
        shadows.push(part.trim());
        const sharp = shadows.filter((s) => {
          const lengths = s.replace(/^(?:rgba?|color)\([^)]*\)/, '').replace(/inset/, '').trim().split(/\s+/);
          return s !== 'none' && Number.parseFloat(lengths[2] ?? '0') === 0;
        });
        el.style.setProperty('box-shadow', sharp.join(', ') || 'none', 'important');
      }
    },
    { states: [...STATES], sizes: [...SIZES], cell: CELL },
  );
  const shot = await page.locator('#lamp-gallery').screenshot({ animations: 'disabled', scale: 'device' });
  return page.evaluate(
    async ({ base64, states, sizes, cell, scale }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const g = canvas.getContext('2d', { willReadFrequently: true })!;
      g.drawImage(image, 0, 0);
      const out: Array<{ size: string; state: string; width: number; height: number }> = [];
      const cellPx = cell * scale;
      sizes.forEach((size, row) => {
        states.forEach((state, col) => {
          const { data } = g.getImageData(col * cellPx, row * cellPx, cellPx, cellPx);
          let [minX, minY, maxX, maxY] = [cellPx, cellPx, -1, -1];
          for (let y = 0; y < cellPx; y++) {
            for (let x = 0; x < cellPx; x++) {
              const i = (y * cellPx + x) * 4;
              // The grey is 128, 128, 128: a pixel this far from it is the lamp.
              if (Math.abs(data[i]! - 128) + Math.abs(data[i + 1]! - 128) + Math.abs(data[i + 2]! - 128) > 30) {
                minX = Math.min(minX, x);
                maxX = Math.max(maxX, x);
                minY = Math.min(minY, y);
                maxY = Math.max(maxY, y);
              }
            }
          }
          out.push({ size: size.name, state: state || 'no session', width: (maxX - minX + 1) / scale, height: (maxY - minY + 1) / scale });
        });
      });
      return out;
    },
    { base64: shot.toString('base64'), states: [...STATES], sizes: [...SIZES], cell: CELL, scale: SCALE },
  );
}

for (const scheme of ['light', 'dark'] as const) {
  test(`every state is as wide and as tall as the others, at every size, ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await openPage(page, { fixture: fixture('typical'), view: 'board' });
    const lamps = await measure(page);
    for (const size of SIZES) {
      const ofSize = lamps.filter((l) => l.size === size.name);
      const extents = ofSize.flatMap((l) => [l.width, l.height]);
      const spread = Math.max(...extents) - Math.min(...extents);
      const drawn = ofSize.map((l) => `${l.state} ${l.width}x${l.height}`).join(', ');
      expect(spread, `${scheme}, ${size.name}: every state the same size, saw ${drawn}`).toBeLessThanOrEqual(TOLERANCE);
    }
  });
}

// ---------- face and ring: concentric and even, from pixels ----------

/** Every size of the component (docs/lamps.md): its classes, as lamp() draws it. */
const COMPONENT_SIZES = [
  { name: 'normal', classes: 'lamp' },
  { name: 'medium', classes: 'lamp medium' },
  { name: 'small', classes: 'lamp small' },
  { name: 'tiny', classes: 'lamp tiny' },
] as const;
const LOOKS = ['busy', 'waiting', 'failed', 'quiet'] as const;
const CONCENTRIC = 0.5;
const EVEN_RING = 0.5;
const GREY = 128;
/** The band's colour in the ring picture: pure blue, which no face has. */
const BLUE = 'rgb(0,0,255)';
/** The tokens a lamp's band is drawn in (the lamp block of styles.css): set to blue, the band is the blue in the picture. */
const BAND_TOKENS = ['--lamp-off-ring', '--lamp-rim', '--lamp-busy-edge', '--lamp-call-ring', '--lamp-call-edge'];

/** A part of a picture, in device pixels, with one lamp in its middle and nothing else drawn in it. */
interface Window {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Makes each lamp marked data-measure drawable on its own: its band in `band` (blue, or the grey itself so only the
 * face is left) and its glow taken away (a blurred outer shadow fades out past the lamp and is no part of it; inner
 * shadows and rings stay). Nothing else about the lamp, or where it stands, changes.
 */
async function paintBand(page: Page, band: string): Promise<void> {
  await page.evaluate(
    ({ band: colour, tokens }) => {
      for (const el of document.querySelectorAll<HTMLElement>('[data-measure]')) {
        for (const token of tokens) el.style.setProperty(token, colour);
        el.style.removeProperty('box-shadow');
        const shadows: string[] = [];
        let depth = 0;
        let part = '';
        for (const ch of getComputedStyle(el).boxShadow) {
          if (ch === '(') depth++;
          if (ch === ')') depth--;
          if (ch === ',' && depth === 0) {
            shadows.push(part.trim());
            part = '';
          } else part += ch;
        }
        shadows.push(part.trim());
        const kept = shadows.filter((s) => s !== 'none' && (s.includes('inset') || Number.parseFloat(s.replace(/^(?:rgba?|color)\([^)]*\)/, '').replace(/inset/, '').trim().split(/\s+/)[2] ?? '0') === 0));
        el.style.setProperty('box-shadow', kept.join(', ') || 'none', 'important');
      }
    },
    { band, tokens: BAND_TOKENS },
  );
}

interface Geometry {
  /** Which lamp: its size and look, or its place. */
  name: string;
  /** The ring's thickness the component asks for (--ring), in CSS px. */
  asked: number;
  /** Centre of the face (its shape, and its shading) from the centre of the ring, in CSS px. */
  shape: number;
  shading: number;
  /** The ring's thickness along 8 rays from its centre, in CSS px. */
  thickness: number[];
}

/**
 * Measures a lamp in each window of the two pictures (the ring picture, its band blue, and the face picture, its band
 * the grey), in the page (an image decodes there): where the ring's centre is, where the face's shape and its light
 * are from it, and how thick the ring is along 8 rays.
 */
async function geometry(page: Page, lamps: Array<{ name: string; asked: number; window: Window }>, pictures: { ring: string; face: string }, dpr: number): Promise<Geometry[]> {
  return page.evaluate(
    async ({ lamps, pictures, dpr, grey }) => {
      const read = async (base64: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const g = canvas.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(image, 0, 0);
        return { width: image.width, height: image.height, data: g.getImageData(0, 0, image.width, image.height).data };
      };
      const [ring, face] = await Promise.all([read(pictures.ring), read(pictures.face)]);
      return lamps.map(({ name, asked, window: win }) => {
        const px = (img: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number, c: number) => {
          const [ax, ay] = [win.x + x, win.y + y];
          return ax < 0 || ay < 0 || ax >= img.width || ay >= img.height ? grey : img.data[(ay * img.width + ax) * 4 + c]!;
        };
        /** How blue a pixel of the ring picture is, 0 to 1: the share of the band in it. */
        const blue = (x: number, y: number) => Math.max(0, Math.min(1, (px(ring, x, y, 2) - px(ring, x, y, 0) - 12) / 243));
        /** How far a pixel of the face picture is from the grey. */
        const away = (x: number, y: number) => Math.abs(px(face, x, y, 0) - grey) + Math.abs(px(face, x, y, 1) - grey) + Math.abs(px(face, x, y, 2) - grey);
        let [rw, rx, ry, sw, sx, sy] = [0, 0, 0, 0, 0, 0];
        for (let y = 0; y < win.h; y++) {
          for (let x = 0; x < win.w; x++) {
            const b = blue(x, y);
            rw += b;
            rx += b * (x + 0.5);
            ry += b * (y + 0.5);
            const shape = Math.min(1, away(x, y) / 45);
            sw += shape;
            sx += shape * (x + 0.5);
            sy += shape * (y + 0.5);
          }
        }
        const [cx, cy] = [rx / rw, ry / rw];
        const [fx, fy] = [sx / sw, sy / sw];
        const shape = Math.hypot(fx - cx, fy - cy) / dpr;
        // Where the face is lit from: the face's colour differs most from its edge colour at the highlight, so the
        // centre of that difference (inside the face, clear of its antialiased edge) is where the light is.
        const radius = Math.sqrt(sw / Math.PI);
        const inside: Array<[number, number, number]> = [];
        for (let y = 0; y < win.h; y++) {
          for (let x = 0; x < win.w; x++) {
            const r = Math.hypot(x + 0.5 - fx, y + 0.5 - fy);
            if (r <= 0.85 * radius) inside.push([x, y, r]);
          }
        }
        const rim = inside.filter(([, , r]) => r >= 0.6 * radius).map(([x, y]) => away(x, y));
        const reference = rim.reduce((a, b) => a + b, 0) / Math.max(1, rim.length);
        let [lw, lx, ly] = [0, 0, 0];
        for (const [x, y] of inside) {
          const w = (away(x, y) - reference) ** 2;
          lw += w;
          lx += w * (x + 0.5);
          ly += w * (y + 0.5);
        }
        const shading = lw === 0 ? 0 : Math.hypot(lx / lw - cx, ly / lw - cy) / dpr;
        // The band's thickness along a ray: the blue it crosses, summed in small steps (bilinear).
        const at = (x: number, y: number) => {
          const [x0, y0] = [Math.floor(x - 0.5), Math.floor(y - 0.5)];
          const [tx, ty] = [x - 0.5 - x0, y - 0.5 - y0];
          const v = (a: number, b: number) => (a < 0 || b < 0 || a >= win.w || b >= win.h ? 0 : blue(a, b));
          return v(x0, y0) * (1 - tx) * (1 - ty) + v(x0 + 1, y0) * tx * (1 - ty) + v(x0, y0 + 1) * (1 - tx) * ty + v(x0 + 1, y0 + 1) * tx * ty;
        };
        const thickness: number[] = [];
        for (let k = 0; k < 8; k++) {
          const [dx, dy] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
          let sum = 0;
          const step = 0.05;
          for (let t = 0; t < Math.max(win.w, win.h) / 2; t += step) sum += at(cx + dx * t, cy + dy * t) * step;
          thickness.push(sum / dpr);
        }
        return { name, asked, shape, shading, thickness };
      });
    },
    { lamps, pictures, dpr, grey: GREY },
  );
}

/** What is wrong with each measured lamp: its face off the ring's centre, its ring uneven, or not as thick as asked. */
function faults(found: Geometry[]): string[] {
  const bad: string[] = [];
  for (const g of found) {
    if (g.shape > CONCENTRIC) bad.push(`${g.name}: the face is ${g.shape.toFixed(2)} px off the ring's centre`);
    if (g.shading > CONCENTRIC) bad.push(`${g.name}: the face's light is ${g.shading.toFixed(2)} px off the ring's centre`);
    const spread = Math.max(...g.thickness) - Math.min(...g.thickness);
    if (spread > EVEN_RING) bad.push(`${g.name}: the ring is ${Math.min(...g.thickness).toFixed(2)} to ${Math.max(...g.thickness).toFixed(2)} px thick over 8 angles`);
    const mean = g.thickness.reduce((a, b) => a + b, 0) / g.thickness.length;
    if (Math.abs(mean - g.asked) > EVEN_RING) bad.push(`${g.name}: the ring is ${mean.toFixed(2)} px thick, the component asks ${g.asked}`);
  }
  return bad;
}

const summary = (found: Geometry[]) => JSON.stringify(found.map((g) => [g.name, +g.shape.toFixed(2), +g.shading.toFixed(2), g.thickness.map((t) => +t.toFixed(2))]));

/** The places of the page a lamp stands in, as a person meets them: how to get there and which lamps to measure. */
interface Place {
  name: string;
  open: (page: Page) => Promise<void>;
  /** The lamps of the place; the ones whose windows would overlap are left out, so each window holds one lamp. */
  lamps: string;
}

/** A fixture whose sessions work in worktrees and run shells, so a repo's row has its worktree and shells lamps. */
function withWork(): Fixture {
  const f = fixture('typical');
  const repo = f.state.repos.find((r) => r.sessions.some((s) => s.live)) ?? f.state.repos[0]!;
  const shell = (command: string) => ({ taskId: `sh-${command.length}`, toolUseId: `tu-${command.length}`, command, startedAt: NOW - 5 * 60_000 });
  repo.sessions = [
    demoSession(NOW, { name: 'checkout-address', cwd: `${repo.path}/.claude/worktrees/checkout-address`, branch: 'worktree-checkout-address', status: 'busy', state: 'running', activity: 'busy', startedAt: NOW - 50 * 60_000, work: { agents: [], shells: [shell('npm test'), shell('npm run gate'), shell('npm run typecheck')] } }),
    ...repo.sessions,
  ];
  return f;
}

const PLACES: Place[] = [
  {
    name: "the rail's Health dot",
    // Lit only while Health has something to look at: a server that is not signed in no longer is, a step left is.
    open: (page) => {
      const f = fixture('typical');
      f.state.setup = { ...f.state.setup!, statusLine: 'none' };
      return openPage(page, { fixture: f, view: 'board' });
    },
    lamps: '.view-dot[data-dot="health"]',
  },
  {
    name: 'the version chip',
    open: (page) => openPage(page, { fixture: exchange({ security: false }) }),
    lamps: '#version-chip .lamp',
  },
  {
    name: "a repo's worktree and shells lamps",
    open: (page) => openPage(page, { fixture: withWork(), view: 'board' }),
    lamps: '.work-line .lamp',
  },
  {
    name: 'the Tasks legend',
    open: async (page) => {
      await openPage(page, { fixture: fixture('typical'), view: 'tasks' });
      await page.locator('.lamp-legend > summary').click();
      await expect(page.locator('#lamp-legend-list .lamp').first()).toBeVisible();
    },
    lamps: '#lamp-legend-list .lamp',
  },
  {
    name: 'the Now strip',
    open: (page) => openPage(page, { fixture: fixture('typical'), view: 'board' }),
    lamps: '.now .lamp',
  },
  {
    name: "the loading screen's board",
    open: (page) => showStatus(page, { kind: 'error', title: 'Bulbboard cannot read its files', detail: 'Moved out of this Mac.' }),
    lamps: '#status-lights .lamp',
  },
  {
    name: "the loading screen's steps",
    open: (page) => showStatus(page, { kind: 'update', title: 'Updating to 9.1.0…', detail: 'Installing dependencies.', steps: { at: 2, count: 5 } }),
    lamps: '.status-steps .lamp',
  },
];

/** The status screen (public/status.js) as Bulbboard shows it while it starts, says what `spec` says. */
async function showStatus(page: Page, spec: object): Promise<void> {
  await openPage(page, { hello: 'down', ready: false });
  await page.evaluate((s) => import(/* @vite-ignore */ String('/status.js')).then((m: { showStatus: (spec: object) => void }) => m.showStatus(s)), spec);
}

/**
 * How far a lamp is moved across and down, in CSS px: 0, 0.25, 0.5 and 0.75 (at 2x: 0, 0.5, 1 and 1.5 device px),
 * moved by the layout (left and top, as a line height or a flex centring puts it). Both engines round a box's
 * place to whole device pixels before they paint it, so the lamp is drawn the same at each. A transform is not rounded:
 * under a translate of a fraction the Calling face's light lands up to 0.7 px off its ring in WebKit, so no lamp stands
 * under one, which the test checks of every lamp it measures.
 */
const OFFSETS = [0, 0.25, 0.5, 0.75] as const;
/** At most this many lamps of a place are measured: enough for each look the place shows. */
const PER_PLACE = 6;

/**
 * Marks the visible lamps of `selector` whose windows do not overlap (data-measure), moves each by `offset` in the
 * layout, and leaves nothing else drawn: the rest of the page is hidden but keeps its place (visibility), over the grey.
 * Returns each lamp's window in device pixels in a picture of `clip`, and the lamps that stand under a transform.
 */
async function isolate(page: Page, selector: string, offset: number, dpr: number): Promise<{ clip: { x: number; y: number; width: number; height: number }; lamps: Array<{ name: string; asked: number; window: Window }>; transformed: string[] }> {
  return page.evaluate(
    ({ selector, offset, dpr, grey, most }) => {
      document.getElementById('lamp-isolate')?.remove();
      // The lamps of the last round get their own inline style back.
      for (const el of document.querySelectorAll<HTMLElement>('[data-measure]')) {
        const own = el.dataset.measure ?? '';
        if (own) el.setAttribute('style', own);
        else el.removeAttribute('style');
        el.removeAttribute('data-measure');
      }
      const style = document.createElement('style');
      style.id = 'lamp-isolate';
      style.textContent = `html { background: rgb(${grey},${grey},${grey}) !important; }
        body, body * { visibility: hidden !important; animation: none !important; transition: none !important; opacity: 1 !important; filter: none !important; }
        [data-measure], [data-measure]::after { visibility: visible !important; }`;
      // Opacity and filters (a dimmed board, a pulse) only fade the colours, and the measure needs them whole: none is left on.
      document.head.append(style);
      const picked: Array<{ el: HTMLElement; box: { x: number; y: number; w: number; h: number } }> = [];
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || getComputedStyle(el).display === 'none') continue;
        const ring = Number.parseFloat(getComputedStyle(el).getPropertyValue('--ring')) || 0;
        const margin = ring + 3;
        const box = { x: r.left - margin, y: r.top - margin, w: r.width + 2 * margin + 1, h: r.height + 2 * margin + 1 };
        if (box.x < 0 || box.y < 0 || box.x + box.w > innerWidth || box.y + box.h > innerHeight) continue;
        if (picked.some((p) => box.x < p.box.x + p.box.w && p.box.x < box.x + box.w && box.y < p.box.y + p.box.h && p.box.y < box.y + box.h)) continue;
        picked.push({ el, box });
        if (picked.length === most) break;
      }
      for (const { el } of picked) {
        el.dataset.measure = el.getAttribute('style') ?? '';
        if (getComputedStyle(el).position === 'relative') {
          el.style.setProperty('left', `${offset}px`);
          el.style.setProperty('top', `${offset}px`);
        } else {
          el.style.setProperty('margin-left', `${offset}px`);
          el.style.setProperty('margin-top', `${offset}px`);
        }
      }
      const left = Math.floor(Math.min(...picked.map((p) => p.box.x)));
      const top = Math.floor(Math.min(...picked.map((p) => p.box.y)));
      const right = Math.ceil(Math.max(...picked.map((p) => p.box.x + p.box.w)));
      const bottom = Math.ceil(Math.max(...picked.map((p) => p.box.y + p.box.h)));
      /** The lamp itself or a box around it with a transform, which no engine rounds to whole pixels. */
      const transformed = picked
        .filter(({ el }) => {
          for (let at: Element | null = el; at; at = at.parentElement) {
            const style = getComputedStyle(at);
            if (style.transform !== 'none' || style.translate !== 'none' || style.scale !== 'none' || style.rotate !== 'none') return true;
          }
          return false;
        })
        .map(({ el }) => el.className);
      return {
        transformed,
        clip: { x: left, y: top, width: right - left, height: bottom - top },
        lamps: picked.map(({ el, box }) => ({
          name: `${el.className} ${el.dataset.state ?? ''} at (${(box.x + 0).toFixed(2)}, ${(box.y + 0).toFixed(2)})`,
          asked: Number.parseFloat(getComputedStyle(el).getPropertyValue('--ring')),
          window: { x: Math.floor((box.x - left) * dpr), y: Math.floor((box.y - top) * dpr), w: Math.ceil(box.w * dpr), h: Math.ceil(box.h * dpr) },
        })),
      };
    },
    { selector, offset, dpr, grey: GREY, most: PER_PLACE },
  );
}

for (const dpr of [1, 2]) {
  test.describe(`at device pixel ratio ${dpr}`, () => {
    test.use({ deviceScaleFactor: dpr });
    for (const scheme of ['light', 'dark'] as const) {
      test(`the face and the ring of every lamp are concentric and the ring is even, ${scheme}`, async ({ page, browserName }) => {
        // The small and the tiny lamp are the ones that can go wrong; WebKit draws them as well, the Mac app's page is WebKit's.
        const sizes = browserName === 'webkit' ? COMPONENT_SIZES.filter((s) => s.name === 'small' || s.name === 'tiny') : COMPONENT_SIZES;
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await openPage(page, { fixture: fixture('typical'), view: 'board' });
        // Each size and look in a cell of its own on grey, marked to measure.
        await page.evaluate(
          ({ classes, looks, cell, grey }) => {
            document.getElementById('lamp-gallery')?.remove();
            const gallery = document.createElement('div');
            gallery.id = 'lamp-gallery';
            gallery.style.cssText = `position:fixed;left:0;top:0;z-index:99999;display:grid;grid-template-columns:repeat(${looks.length},${cell}px);background:rgb(${grey},${grey},${grey})`;
            for (const klass of classes) {
              for (const look of looks) {
                const box = document.createElement('div');
                box.style.cssText = `width:${cell}px;height:${cell}px;display:grid;place-items:center`;
                const lamp = document.createElement('span');
                lamp.className = klass;
                lamp.dataset.state = look;
                lamp.dataset.measure = '';
                box.append(lamp);
                gallery.append(box);
              }
            }
            document.body.append(gallery);
          },
          { classes: sizes.map((s) => s.classes), looks: [...LOOKS], cell: CELL, grey: GREY },
        );
        const asked = await page.locator('#lamp-gallery .lamp').evaluateAll((els) => els.map((el) => Number.parseFloat(getComputedStyle(el).getPropertyValue('--ring'))));
        const shoot = async (band: string) => {
          await paintBand(page, band);
          return (await page.locator('#lamp-gallery').screenshot({ animations: 'disabled', scale: 'device' })).toString('base64');
        };
        const pictures = { ring: await shoot(BLUE), face: await shoot(`rgb(${GREY},${GREY},${GREY})`) };
        const cellPx = CELL * dpr;
        const lamps = sizes.flatMap((size, row) => LOOKS.map((look, col) => ({ name: `${size.name} ${look}`, asked: asked[row * LOOKS.length + col]!, window: { x: col * cellPx, y: row * cellPx, w: cellPx, h: cellPx } })));
        const found = await geometry(page, lamps, pictures, dpr);
        expect(faults(found), `${scheme}, ${dpr}x: ${summary(found)}`).toEqual([]);
      });

      // The same, of every lamp where it stands on the page (decided 2026-11-24: the places in the person's screenshots
      // of uneven lamps), moved 0, 0.25, 0.5 and 0.75 CSS px in the layout.
      for (const place of PLACES) {
        test(`${place.name}: face and ring concentric, the ring even, wherever it stands, ${scheme}`, async ({ page }) => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
          await place.open(page);
          await expect(page.locator(place.lamps).first()).toBeAttached();
          // In sight: only a lamp inside the screen is measured, and Repos' Background sessions can stand above a repo's row.
          await page.locator(place.lamps).first().scrollIntoViewIfNeeded();
          const bad: string[] = [];
          const seen: string[] = [];
          for (const offset of OFFSETS) {
            const { clip, lamps, transformed } = await isolate(page, place.lamps, offset, dpr);
            expect(lamps.length, `${place.name}: a lamp to measure`).toBeGreaterThan(0);
            expect(transformed, `${place.name}: no lamp stands under a transform`).toEqual([]);
            const shoot = async (band: string) => {
              await paintBand(page, band);
              return (await page.screenshot({ clip, animations: 'disabled', scale: 'device' })).toString('base64');
            };
            const pictures = { ring: await shoot(BLUE), face: await shoot(`rgb(${GREY},${GREY},${GREY})`) };
            const found = await geometry(page, lamps.map((l) => ({ ...l, name: `+${offset} px: ${l.name}` })), pictures, dpr);
            bad.push(...faults(found));
            seen.push(summary(found));
          }
          expect(bad, `${place.name}, ${scheme}, ${dpr}x: ${seen.join(' ')}`).toEqual([]);
        });
      }
    }
  });
}
