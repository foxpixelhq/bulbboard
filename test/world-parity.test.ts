// The loading map is the landing page's map (the site's is the better one, and the app shows it
// exactly as the landing page does). This pins the app's drawing to the values the site draws with, so neither
// can drift without a test saying so: the numbers (LOOK in public/exchange.js, which mapData() carries to the
// site's generated world), the rules of public/styles.css that draw them, the tokens they draw in, and the
// timing and steps of a call.
//
// The site's values are copied below from the landing page's source:
// src/components/WorldBackground.astro, src/styles/world.css and src/scripts/world.ts. When the site's drawing
// changes on purpose, change the pins and the app together. To check the pins against a checkout of the site
// itself, name it: BULBBOARD_SITE=/path/to/landing-page node --test test/world-parity.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as exchange from '../public/exchange.js';
// @ts-expect-error: plain JavaScript served to the page, without types.
import * as map from '../public/map.js';

const { LOOK, CALL_MS, EVERY_MS, RUN_OUT, RUN_IN, lookVars } = exchange as {
  LOOK: Record<string, unknown> & { call: { steps: Record<string, unknown> } };
  CALL_MS: number;
  EVERY_MS: number;
  RUN_OUT: [number, number];
  RUN_IN: [number, number];
  lookVars: () => Record<string, string>;
};
const { MAP_WIDTH, MAP_HEIGHT } = map as { MAP_WIDTH: number; MAP_HEIGHT: number };

const appCss = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const paletteCss = readFileSync(new URL('../public/palette.css', import.meta.url), 'utf8');

// ---------------------------------------------------------------------------------------------------------
// The site's values, as the site writes them.
// ---------------------------------------------------------------------------------------------------------

/** src/styles/world.css, rule by rule (a comment or a media query that is only the site's is left out). */
const SITE_CSS = `
.world { position: absolute; inset: 0; z-index: -1; overflow: clip; pointer-events: none; container: world / size; mask-image: linear-gradient(to bottom, transparent 0, var(--ink) 14%, var(--ink) 52%, transparent 100%); }
.w-map { position: absolute; left: 50%; top: 50%; width: min(100cqw, 202.84cqh); aspect-ratio: 1000 / 493; transform: translate(-50%, -50%); container-type: inline-size; }
@container world (max-aspect-ratio: 5 / 4) { .w-map { width: max(100cqw, 202.84cqh); } }
.w-map svg, .w-slot { position: absolute; inset: 0; width: 100%; height: 100%; }
.w-base { fill: none; stroke: var(--ink-faint); stroke-linecap: round; stroke-linejoin: round; opacity: 0.55; }
.w-land { stroke-width: 0.7; opacity: 0.3; }
.w-lines { stroke-width: max(1px, 0.2cqw); opacity: 0.6; vector-effect: non-scaling-stroke; }
.w-stops { fill: var(--page); stroke-width: max(1px, 0.16cqw); opacity: 0.8; vector-effect: non-scaling-stroke; }
.w-r, .w-still { fill: none; stroke-linecap: round; stroke-linejoin: round; stroke-width: 3.4; }
.w-r { opacity: 0; }
.w-r1 { stroke: var(--lamp-call-ring); stroke-opacity: 0.34; }
.w-r2 { stroke: var(--gold-mark); stroke-opacity: 0.4; }
.w-still { opacity: 0; stroke: none; }
.w-still circle { fill: var(--gold-mark); }
.w-still path { fill: none; }
.w-still .w-r1 { stroke: var(--lamp-call-ring); }
.w-still .w-r2 { stroke: var(--gold-mark); }
.w-slot i { position: absolute; display: block; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%; opacity: 0; }
.w-core, .w-gold { background: var(--gold-mark); }
.w-rose { background: var(--rose); }
.w-ring { border: 1.5px solid var(--lamp-call-ring); }
.w-slot .w-spark { width: 26px; height: 26px; margin: -13px 0 0 -13px; left: 0; top: 0; background: radial-gradient(circle, var(--spark-hi) 0 18%, var(--gold-mark) 22% 36%, transparent 70%); }
`;

/** Which of the app's rules draws what the site's rule does: [the site's selector, the app's selector]. */
const PAIRS: Array<[site: string, app: string]> = [
  ['.world', '.status-exchange'],
  ['.w-map', '.exchange-stage'],
  ['@container world (max-aspect-ratio: 5 / 4) { .w-map', '@container world (max-aspect-ratio: 5 / 4) { .exchange-stage'],
  ['.w-map svg, .w-slot', '.exchange-stage svg, .exchange-slot'],
  ['.w-base', '.metro-base'],
  ['.w-land', '.metro-land'],
  ['.w-lines', '.metro-lines'],
  ['.w-stops', '.metro-stops'],
  ['.w-r, .w-still', '.exchange-route, .metro-still'],
  ['.w-r', '.exchange-route'],
  ['.w-r1', '.route-out'],
  ['.w-r2', '.route-back'],
  ['.w-still', '.metro-still'],
  ['.w-still circle', '.metro-still circle'],
  ['.w-still path', '.metro-still path'],
  ['.w-still .w-r1', '.metro-still .route-out'],
  ['.w-still .w-r2', '.metro-still .route-back'],
  ['.w-slot i', '.exchange-slot i'],
  ['.w-core, .w-gold', '.exchange-core, .exchange-gold'],
  ['.w-rose', '.exchange-rose'],
  ['.w-ring', '.exchange-ring'],
  ['.w-slot .w-spark', '.exchange-slot .exchange-spark'],
];

/** Where the app means to draw otherwise, each with its reason: [selector in the app, property, the site's value, the app's]. */
const DELIBERATE: Array<[string, string, string, string]> = [
  // The app's status screen is a dialog that can scroll; the map stays where the screen is.
  ['.status-exchange', 'position', 'absolute', 'fixed'],
  // The station's fill is the page's ground: the site's --page, the status screen's --map-page (same colours, below).
  ['.metro-stops', 'fill', 'var(--page)', 'var(--map-page)'],
];

/** The tokens the site's ground and spark are, in the dark theme and the light (src/styles/site-tokens.css, tokens.generated.css). */
const SITE_TOKENS = {
  page: { dark: '--terminal-bg', light: '--board-lo' },
  sparkHi: '#fffaf0',
};

/** src/components/WorldBackground.astro, src/scripts/world.ts, scripts/lib/world.ts: the numbers. */
const SITE_NUMBERS = {
  ring: { hub: 8.5, interchange: 5.5, station: 4 },
  still: { cities: ['Washington, D.C.', 'Tokyo'], dot: 5, hub: 4 },
  route: { bleed: 6 },
  call: { ms: 4800, everyMs: 3600, firstMs: 900, slots: 2 },
  runOut: [0.06, 0.36],
  runIn: [0.4, 0.7],
  ring_steps: [
    { offset: 0, opacity: 0, scale: 0.8, ease: '' },
    { offset: 0.03, opacity: 0.9, scale: 1, ease: 'ease-out' },
    { offset: 0.3, opacity: 0, scale: 3.2, ease: '' },
    { offset: 1, opacity: 0, scale: 3.2, ease: '' },
  ],
  steps: {
    routeOut: [[0, 0], [0.06, 0], [0.09, 1], [0.86, 1], [1, 0]],
    routeBack: [[0, 0], [0.4, 0], [0.44, 1], [0.86, 1], [1, 0]],
    rose: [[0, 0], [0.04, 1], [0.14, 0.4], [0.24, 1], [0.34, 0.4], [0.44, 1], [0.52, 1], [0.57, 0], [1, 0]],
    core: [[0, 0], [0.34, 0], [0.37, 1], [0.78, 1], [1, 0]],
    gold: [[0, 0], [0.68, 0], [0.72, 1], [0.86, 1], [1, 0]],
    spark: [[0, 0], [0.05, 0], [0.07, 1], [0.69, 1], [0.71, 0], [1, 0]],
  },
};

// ---------------------------------------------------------------------------------------------------------
// Reading CSS: rules as selector -> declarations, the app's with LOOK's numbers put in where it reads them.
// ---------------------------------------------------------------------------------------------------------

/** Numbers as numbers (0.70 and .7 are the same), so two ways of writing one value agree. */
const canon = (v: string) =>
  v
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/(?<![\w-])-?(\d*\.?\d+)/g, (n) => String(parseFloat(n)))
    // calc(26px / -2) is -13px, as the site writes it; calc(2.0284 * 100cqh) is 202.84cqh.
    .replace(/calc\((-?[\d.]+)px \/ -2\)/g, (_, n) => `${-parseFloat(n) / 2}px`)
    .replace(/calc\(([\d.]+) \* 100cqh\)/g, (_, r) => `${Math.round(parseFloat(r) * 10000) / 100}cqh`);

function declarations(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const decl of body.split(';')) {
    const at = decl.indexOf(':');
    if (at > 0) out[decl.slice(0, at).trim()] = decl.slice(at + 1).trim();
  }
  return out;
}

/** Every rule of a stylesheet, comments out, whitespace gone: [selector, body] in order, an at-rule's rules named after it. */
function rules(css: string): Array<[string, string]> {
  const flat = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
  const found: Array<[string, string]> = [];
  const scan = (text: string, prefix: string) => {
    let i = 0;
    while (i < text.length) {
      const open = text.indexOf('{', i);
      if (open < 0) break;
      const selector = text.slice(i, open).trim();
      let depth = 1;
      let close = open;
      while (depth) {
        close++;
        depth += text[close] === '{' ? 1 : text[close] === '}' ? -1 : 0;
      }
      const body = text.slice(open + 1, close);
      if (selector.startsWith('@container') || selector.startsWith('@media')) scan(body, `${prefix}${selector} { `);
      else found.push([prefix + selector, body.trim()]);
      i = close + 1;
    }
  };
  scan(flat, '');
  return found;
}

/** What the rules with this selector declare, merged in order. */
const declared = (list: Array<[string, string]>, selector: string) => Object.assign({}, ...list.filter(([s]) => s === selector).map(([, body]) => declarations(body))) as Record<string, string>;

/** The app's rule with the custom properties LOOK makes put in, and written the way the site writes a value. */
function appRule(selector: string): Record<string, string> {
  const vars = lookVars();
  const put = (v: string) => v.replace(/var\((--map-[a-z-]+)\)/g, (whole, name) => vars[name] ?? whole);
  const out = declared(rules(appCss), selector);
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, canon(put(v))]));
}

const siteRules = rules(SITE_CSS);
const siteRule = (selector: string) => Object.fromEntries(Object.entries(declared(siteRules, selector)).map(([k, v]) => [k, canon(v)]));

describe('the loading map is drawn as the landing page draws its map', () => {
  for (const [site, app] of PAIRS) {
    it(`${app} declares what the site's ${site.replace(/^@container [^{]*\{ /, '')} does`, () => {
      const want = siteRule(site);
      assert.ok(Object.keys(want).length > 0, `the pin of ${site} is not empty`);
      for (const [selector, property, siteValue, appValue] of DELIBERATE) {
        if (app === selector && property in want) {
          assert.equal(want[property], canon(siteValue), `the pinned site value of ${property}`);
          want[property] = canon(appValue);
        }
      }
      assert.deepEqual(appRule(app), want);
    });
  }

  it('is drawn on the same ground: the site’s page colour is the status screen’s, in both themes', () => {
    const { dark, light } = SITE_TOKENS.page;
    const screen = declared(rules(appCss), '.status-screen');
    assert.equal(screen['--map-page'], `var(${dark})`, 'the dark theme');
    assert.equal(declared(rules(appCss), ":root[data-theme='light'] .status-screen")['--map-page'], `var(${light})`, 'the light theme, chosen');
    assert.equal(declared(rules(appCss), "@media (prefers-color-scheme: light) { :root:not([data-theme='dark']) .status-screen")['--map-page'], `var(${light})`, 'and by the system');
    assert.equal(declared(rules(appCss), ".status-screen[data-mood='live'], .status-screen[data-mood='off']").background, 'var(--map-page)', 'under the map while it shows');
    assert.deepEqual(LOOK.page, SITE_TOKENS.page, 'and LOOK says so for the site');
  });

  it('shines with the site’s spark colour, a token of the palette', () => {
    assert.match(paletteCss, new RegExp(`^\\s*--spark-hi:\\s*${SITE_TOKENS.sparkHi};`, 'm'));
  });

  it('reads its numbers from LOOK and writes none of its own: every one is a custom property', () => {
    const vars = lookVars();
    for (const name of Object.keys(vars)) assert.ok(appCss.includes(`var(${name})`), `${name} is read by styles.css`);
    for (const [name, value] of Object.entries(vars)) assert.ok(value.length > 0, name);
    assert.equal(vars['--map-aspect'], `${MAP_WIDTH} / ${MAP_HEIGHT}`);
    assert.equal(LOOK.frame && (LOOK.frame as { tall: string }).tall, '5 / 4');
    assert.ok(appCss.includes(`@container world (max-aspect-ratio: ${(LOOK.frame as { tall: string }).tall})`), 'a screen taller than LOOK.frame.tall fills the screen and is sliced');
  });
});

describe('the loading map has the landing page’s numbers (LOOK, which mapData() gives the site)', () => {
  it('has its rings, the still call and the room round a route', () => {
    assert.deepEqual(LOOK.ring, SITE_NUMBERS.ring);
    assert.deepEqual(LOOK.still, SITE_NUMBERS.still);
    assert.equal((LOOK.route as { bleed: number }).bleed, SITE_NUMBERS.route.bleed);
  });

  it('has its call: 4.8 s long, one every 3.6 s, the first after 0.9 s, two in flight, the runs of its light', () => {
    assert.deepEqual([CALL_MS, EVERY_MS], [SITE_NUMBERS.call.ms, SITE_NUMBERS.call.everyMs]);
    assert.deepEqual(LOOK.call, { ...SITE_NUMBERS.call, steps: LOOK.call.steps });
    assert.deepEqual([RUN_OUT, RUN_IN], [SITE_NUMBERS.runOut, SITE_NUMBERS.runIn]);
  });

  it('has the steps of its call: which light is on, when', () => {
    const { ring: rings, ...fades } = LOOK.call.steps as Record<string, unknown> & { ring: unknown };
    assert.deepEqual(fades, SITE_NUMBERS.steps);
    assert.deepEqual(rings, SITE_NUMBERS.ring_steps);
  });
});

// When the site is at hand, the pins are checked against it: a change of its drawing shows here.
const SITE_DIR = process.env.BULBBOARD_SITE;
describe('the pins are the site’s (BULBBOARD_SITE names a checkout of it)', () => {
  it('has world.css as pinned, and the call’s timing in world.ts', () => {
    if (!SITE_DIR || !existsSync(join(SITE_DIR, 'src/styles/world.css'))) return; // no checkout of the site on this machine
    const css = readFileSync(join(SITE_DIR, 'src/styles/world.css'), 'utf8');
    const now = rules(css);
    for (const [site] of PAIRS) {
      const have = Object.fromEntries(Object.entries(declared(now, site)).map(([k, v]) => [k, canon(v)]));
      assert.deepEqual(have, siteRule(site), `${site} in the site's world.css`);
    }
    const script = readFileSync(join(SITE_DIR, 'src/scripts/world.ts'), 'utf8');
    assert.match(script, new RegExp(`const EVERY = ${SITE_NUMBERS.call.everyMs};`));
    assert.match(script, new RegExp(`const CALL = ${SITE_NUMBERS.call.ms};`));
    assert.match(script, new RegExp(`const FIRST = ${SITE_NUMBERS.call.firstMs};`));
    const astro = readFileSync(join(SITE_DIR, 'src/components/WorldBackground.astro'), 'utf8');
    assert.match(astro, /ring\(s\.x, s\.y, s\.hub \? 8\.5 : s\.interchange \? 5\.5 : 4\)/);
  });
});
