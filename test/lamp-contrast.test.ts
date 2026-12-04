// The arithmetic of test/lamp-contrast.ts, on facts as Chrome computes them (a small lamp on the dark
// page), and on the same facts with the CSS broken: the checks must see each break.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { type LampFacts, faceLight, outlineOf, parseColor, parseLayers, parseShadows, ratio, shapeOf, splitTop } from './lamp-contrast.ts';

/** A token of public/palette.css in the dark theme (:root) or the light one, as Chrome computes a colour: rgb() or rgba(). */
function paletteColour(theme: 'dark' | 'light', name: string): string {
  const css = readFileSync(new URL('../public/palette.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const block = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0]!;
  const blocks = theme === 'light' ? [block(":root[data-theme='light']"), block(':root')] : [block(':root')];
  const value = (token: string): string => {
    for (const b of blocks) {
      const m = new RegExp(`${token}:\\s*([^;]+);`).exec(b);
      if (m) return m[1]!.trim();
    }
    return assert.fail(`${token} is in palette.css`);
  };
  let v = value(name);
  for (let alias = /^var\((--[\w-]+)\)$/.exec(v); alias; alias = /^var\((--[\w-]+)\)$/.exec(v)) v = value(alias[1]!);
  if (v === 'transparent') return 'rgba(0, 0, 0, 0)';
  const hex = /^#([0-9a-f]{6})$/i.exec(v)?.[1] ?? assert.fail(`${name} is a colour: ${v}`);
  return `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
}

const FACE = 'radial-gradient(circle at 38% 32%, rgb(255, 246, 204) 0%, rgb(255, 214, 74) 45%, rgb(201, 154, 16) 100%)';
const DOT = 'radial-gradient(circle closest-side, rgb(42, 21, 48) 0px, rgb(42, 21, 48) 34%, rgba(0, 0, 0, 0) 42%)';
const CLEAR = 'rgba(0, 0, 0, 0)';
/** A ::before or ::after that draws nothing. */
const NO_PSEUDO = { content: 'none', opacity: 1, backgroundColor: CLEAR, display: 'inline', borderStyle: 'none', borderWidth: 0, borderColor: CLEAR, top: 0 };

/** A small lit lamp as Chrome computes it, on the dark page. */
const lamp = (over: Partial<LampFacts> = {}): LampFacts => ({
  display: 'inline-block',
  visibility: 'visible',
  opacity: 1,
  width: 10,
  height: 10,
  backgroundImage: FACE,
  backgroundColor: CLEAR,
  boxShadow: `${CLEAR} 0px 0px 0px 1px`,
  outlineStyle: 'none',
  outlineWidth: 0,
  outlineColor: 'rgb(251, 239, 228)',
  outlineOffset: 0,
  pseudos: [NO_PSEUDO, NO_PSEUDO],
  behind: [
    { backgroundColor: CLEAR, backgroundImage: 'none' },
    { backgroundColor: 'rgb(23, 10, 28)', backgroundImage: 'none' },
  ],
  ...over,
});

/** The ring of a lamp that waits for you, apart from its face, drawn as its outline. */
const halo = { outlineStyle: 'solid', outlineWidth: 1.5, outlineColor: 'rgb(255, 106, 61)', outlineOffset: 2 };

/** The same ring drawn by ::after: a border 1.5 px wide, its box 4 px out from the lamp's, so 2.5 px apart. */
const ringAfter = (over: Partial<LampFacts['pseudos'][number]> = {}): Partial<LampFacts> => ({
  pseudos: [NO_PSEUDO, { ...NO_PSEUDO, content: '""', display: 'block', borderStyle: 'solid', borderWidth: 1.5, borderColor: 'rgb(255, 143, 143)', top: -4, ...over }],
});

describe('reading computed styles', () => {
  it('parses colours, layers, shadows and top-level commas', () => {
    assert.deepEqual(parseColor('rgb(42, 21, 48)'), [42, 21, 48, 1]);
    assert.deepEqual(parseColor('rgba(0, 0, 0, 0.18)'), [0, 0, 0, 0.18]);
    const mixed = parseColor('color(srgb 0.113725 0.0588235 0.137255 / 0.92)');
    assert.deepEqual(mixed.map((v) => Math.round(v * 100) / 100), [29, 15, 35, 0.92]);
    assert.deepEqual(splitTop('a(1, 2), b, c(d(3, 4), 5)'), ['a(1, 2)', 'b', 'c(d(3, 4), 5)']);
    const layers = parseLayers(`${DOT}, ${FACE}`);
    assert.equal(layers.length, 2);
    assert.deepEqual(layers[1]!.stops.map((s) => s.at), ['0%', '45%', '100%']);
    assert.deepEqual(parseLayers('none'), []);
    const [ring, glow] = parseShadows('rgb(255, 143, 143) 0px 0px 0px 3.5px, rgba(255, 143, 143, 0.45) 0px 0px 16px 4px');
    assert.deepEqual([ring!.blur, ring!.spread, glow!.blur], [0, 3.5, 16]);
    const [inner] = parseShadows('rgb(138, 90, 18) 0px 0px 0px 2px inset');
    assert.deepEqual([inner!.inset, inner!.spread], [true, 2]);
    // color-mix() comes back as color(srgb …), in shadows and in gradients alike.
    const [mixedRing] = parseShadows('color(srgb 0.8 0.671373 0.232157) 0px 0px 0px 1px');
    assert.deepEqual([Math.round(mixedRing!.color[0]), mixedRing!.spread], [204, 1]);
    const [face] = parseLayers('radial-gradient(circle at 38% 32%, color(srgb 1 0.9 0.7) 0%, rgb(255, 214, 74) 48%, color(srgb 0.72 0.6 0.2 / 0.5) 100%)');
    assert.deepEqual(face!.stops.map((s) => s.at), ['0%', '48%', '100%']);
    assert.equal(face!.stops[2]!.color[3], 0.5);
    assert.ok(ratio([0, 0, 0, 1], [255, 255, 255, 1]) > 20.9 && ratio([0, 0, 0, 1], [255, 255, 255, 1]) < 21.1);
  });
});

describe('the shape of a lamp', () => {
  it('is a full face for a lamp lit all over, with no halo', () => {
    assert.deepEqual(shapeOf(lamp()), { problem: null, face: 'full', ring: false, halo: false });
  });

  it('is a dotted face when a second layer puts a dot in its middle', () => {
    assert.equal(shapeOf(lamp({ backgroundImage: `${DOT}, ${FACE}` })).face, 'dotted');
  });

  it('is an empty face with a ring for a lamp drawn as its outline alone', () => {
    const shape = shapeOf(lamp({ backgroundImage: 'none', boxShadow: 'rgb(217, 168, 92) 0px 0px 0px 1.5px inset' }));
    assert.deepEqual([shape.face, shape.ring, shape.halo], ['empty', true, false]);
  });

  it('is full again when the empty face is filled with a colour of its own', () => {
    assert.equal(shapeOf(lamp({ backgroundImage: 'none', backgroundColor: 'rgb(125, 100, 120)' })).face, 'full');
  });

  it('is half for a face lit up to its middle, striped for stripes', () => {
    const half = 'linear-gradient(to top, rgb(201, 138, 46) 0%, rgb(240, 180, 92) 50%, rgba(0, 0, 0, 0) 50%)';
    assert.equal(shapeOf(lamp({ backgroundImage: half })).face, 'half');
    const stripes = 'repeating-linear-gradient(135deg, rgb(255, 211, 139) 0px, rgb(255, 211, 139) 2px, rgb(42, 21, 48) 2px, rgb(42, 21, 48) 5px)';
    assert.equal(shapeOf(lamp({ backgroundImage: stripes })).face, 'striped');
  });

  it('has a halo only with an outline drawn apart from the face, in a colour that shows', () => {
    assert.equal(shapeOf(lamp(halo)).halo, true);
    assert.equal(shapeOf(lamp({ ...halo, outlineOffset: 0 })).halo, false, 'an outline on the edge is a ring, not a halo');
    assert.equal(shapeOf(lamp({ ...halo, outlineStyle: 'none' })).halo, false);
    assert.equal(shapeOf(lamp({ ...halo, outlineColor: CLEAR })).halo, false);
  });

  it('has a halo from a ::before or ::after ring drawn apart from the face, and not from one on its edge', () => {
    assert.equal(shapeOf(lamp(ringAfter())).halo, true);
    assert.equal(shapeOf(lamp(ringAfter({ top: -1.5 }))).halo, false, 'a ring touching the edge leaves no gap');
    // Chrome draws a 1.5 px border 1 px wide on a 1x screen: half a pixel apart is still on the edge.
    assert.equal(shapeOf(lamp(ringAfter({ top: -1.5, borderWidth: 1 }))).halo, false, 'a gap under a pixel is no gap');
    assert.equal(shapeOf(lamp(ringAfter({ content: 'none' }))).halo, false, 'a pseudo-element without content draws nothing');
    assert.equal(shapeOf(lamp(ringAfter({ borderStyle: 'none' }))).halo, false);
    assert.equal(shapeOf(lamp(ringAfter({ borderColor: CLEAR }))).halo, false);
    assert.equal(shapeOf(lamp(ringAfter({ opacity: 0 }))).halo, false);
  });

  it('counts a ring only when it has no blur, a spread and a colour', () => {
    assert.equal(shapeOf(lamp({ boxShadow: 'rgba(255, 211, 139, 0.42) 0px 0px 12px 2px' })).ring, false, 'a glow is no ring');
    assert.equal(shapeOf(lamp({ boxShadow: `${CLEAR} 0px 0px 0px 2px` })).ring, false, 'a transparent rim is no ring');
    assert.equal(shapeOf(lamp({ boxShadow: 'rgb(128, 66, 110) 0px 0px 0px 2px' })).ring, true);
  });

  it('cannot be read when the lamp is hidden', () => {
    for (const hide of [{ display: 'none' }, { visibility: 'hidden' }, { opacity: 0.3 }, { width: 0 }]) {
      assert.match(shapeOf(lamp(hide)).problem ?? '', /not visible/, JSON.stringify(hide));
    }
  });

  it('tells a lit face from a dark one by its brightest colour', () => {
    const dark = lamp({ backgroundImage: 'radial-gradient(circle at 38% 32%, rgb(140, 112, 133) 0%, rgb(125, 100, 120) 70%)' });
    assert.ok(faceLight(lamp()) / faceLight(dark) > 3);
    assert.equal(faceLight(lamp({ backgroundImage: 'none' })), 0);
  });
});

describe('the outline of a lamp', () => {
  it('is 3:1 or more against what is behind it', () => {
    assert.ok(outlineOf(lamp()) >= 3);
  });

  it('counts the rings that have no blur, inside the edge or outside it, and not the glow', () => {
    const glow = 'rgba(255, 143, 143, 0.5) 0px 0px 14px 3px';
    const plain = lamp({ backgroundImage: 'none', backgroundColor: CLEAR, boxShadow: glow });
    assert.equal(outlineOf(plain), 0, 'a glow alone is no outline');
    const ringed = lamp({ backgroundImage: 'none', boxShadow: `rgb(255, 143, 143) 0px 0px 0px 2px, ${glow}` });
    assert.ok(outlineOf(ringed) >= 3);
    const inside = lamp({ backgroundImage: 'none', boxShadow: 'rgb(217, 168, 92) 0px 0px 0px 1.5px inset' });
    assert.ok(outlineOf(inside) >= 3, 'a ring inside the edge outlines an empty lamp');
    const shade = lamp({ backgroundImage: 'none', boxShadow: 'rgba(0, 0, 0, 0.6) 0px 1px 2px 0px inset' });
    assert.equal(outlineOf(shade), 0, 'an inset shade is no outline');
  });

  it('counts the halo', () => {
    assert.ok(outlineOf(lamp({ backgroundImage: 'none', ...halo })) >= 3);
    assert.equal(outlineOf(lamp({ backgroundImage: 'none', ...halo, outlineColor: CLEAR })), 0);
    assert.ok(outlineOf(lamp({ backgroundImage: 'none', ...ringAfter() })) >= 3, 'drawn by ::after too');
    assert.equal(outlineOf(lamp({ backgroundImage: 'none', ...ringAfter({ borderColor: CLEAR }) })), 0);
  });

  it('is 3:1 and has its halo at every size of the component, drawn in whole pixels (docs/lamps.md)', () => {
    // As Chrome computes each size: the face is the size, the band is 2 px at every size (a whole pixel at device pixel
    // ratio 1 and 2), and Calling's ring is the border of its ::after, 2 px out from the box with the face 1 px in.
    const SIZES: Array<[name: string, face: number]> = [['normal', 18], ['medium', 14], ['small', 12], ['tiny', 8]];
    const RING = 2;
    const QUIET_FACE = 'radial-gradient(circle at 50% 50%, rgb(70, 40, 79) 0%, rgb(42, 21, 48) 75%)';
    const quietShadow = 'rgba(0, 0, 0, 0.6) 0px 0px 2px 0px inset, rgb(164, 111, 152) 0px 0px 0px 1px, rgba(0, 0, 0, 0) 0px 0px 0px 2px, rgb(164, 111, 152) 0px 0px 0px 2px';
    const paper = [{ backgroundColor: 'rgb(251, 244, 238)', backgroundImage: 'none' }];
    for (const [name, face] of SIZES) {
      assert.equal(face % 1 + RING % 1, 0, `${name}: whole pixels`);
      const quiet = lamp({ width: face, height: face, backgroundImage: QUIET_FACE, boxShadow: quietShadow });
      assert.ok(outlineOf(quiet) >= 3, `${name}: Quiet's ring on the dark page, saw ${outlineOf(quiet).toFixed(2)}`);
      assert.deepEqual(shapeOf(quiet), { problem: null, face: 'full', ring: true, halo: false }, `${name}: Quiet`);
      const onPaper = lamp({ width: face, height: face, backgroundImage: QUIET_FACE, boxShadow: quietShadow.replaceAll('rgb(164, 111, 152)', 'rgb(128, 66, 110)'), behind: paper });
      assert.ok(outlineOf(onPaper) >= 3, `${name}: Quiet's ring on paper, saw ${outlineOf(onPaper).toFixed(2)}`);
      const calling = lamp({ width: face, height: face, paddingTop: 1, boxShadow: `${CLEAR} 0px 0px 0px 0px`, ...ringAfter({ top: -RING, borderWidth: RING }) });
      assert.equal(shapeOf(calling).halo, true, `${name}: Calling's ring is apart from its face`);
      assert.ok(outlineOf(calling) >= 3, `${name}: Calling's ring on the dark page, saw ${outlineOf(calling).toFixed(2)}`);
      // Fails (docs/design-system.md, Lamps), from the palette's tokens until the lamp block draws it: a rose disc in the
      // call's edge, cut through its middle by a 2 px bar in --night, so its shape is its own without colour.
      for (const theme of ['dark', 'light'] as const) {
        const c = (token: string) => paletteColour(theme, token);
        const [barTop, barFoot] = [face / 2 - 1, face / 2 + 1];
        const failed = (behind: string) =>
          lamp({
            width: face,
            height: face,
            backgroundImage: `linear-gradient(${CLEAR} ${barTop}px, ${c('--night')} ${barTop}px, ${c('--night')} ${barFoot}px, ${CLEAR} ${barFoot}px), radial-gradient(circle at 50% 50%, ${c('--bad-ink')} 0%, ${c('--lamp-call-face-lo')} 100%)`,
            boxShadow: `${c('--lamp-call-edge')} 0px 0px 0px ${RING - 1}px, ${c('--lamp-rim')} 0px 0px 0px ${RING}px, ${c('--lamp-call-edge')} 0px 0px 0px ${RING}px`,
            behind: [{ backgroundColor: behind, backgroundImage: 'none' }],
          });
        assert.equal(barTop % 1, 0, `${name}: Fails' bar is whole pixels`);
        for (const surface of ['--night', '--panel']) {
          const lampOn = failed(c(surface));
          assert.ok(outlineOf(lampOn) >= 3, `${name}, ${theme}: Fails on ${surface}, saw ${outlineOf(lampOn).toFixed(2)}`);
          const shape = shapeOf(lampOn);
          assert.notEqual(shape.face, 'full', `${name}, ${theme}: Fails' face is cut by its bar, apart from Working's and Quiet's full face`);
          assert.equal(shape.halo, false, `${name}, ${theme}: Fails has no ring apart from its face, as Calling has`);
        }
        for (const stop of ['--bad-ink', '--lamp-call-face-lo']) {
          const seen = ratio(parseColor(c('--night')), parseColor(c(stop)));
          assert.ok(seen >= 3, `${name}, ${theme}: Fails' bar against ${stop}, saw ${seen.toFixed(2)}`);
        }
      }
    }
  });

  it('is too weak when the face and the ring are the colour behind the lamp', () => {
    const behind = 'rgb(23, 10, 28)';
    const flat = `radial-gradient(circle, ${behind} 0%, ${behind} 100%)`;
    assert.ok(outlineOf(lamp({ backgroundImage: flat, boxShadow: `${behind} 0px 0px 0px 1px` })) < 1.5);
  });

  it('takes the worst colour of a gradient behind the lamp', () => {
    const board = lamp({ behind: [{ backgroundColor: CLEAR, backgroundImage: 'radial-gradient(at 50% 0%, rgb(23, 10, 28) 0%, rgb(201, 154, 16) 100%)' }] });
    assert.ok(outlineOf(board) < 1.5, 'the face edge is the colour of one of the stops');
  });

  it('is nothing for a hidden lamp', () => {
    assert.equal(outlineOf(lamp({ visibility: 'hidden' })), 0);
  });
});
