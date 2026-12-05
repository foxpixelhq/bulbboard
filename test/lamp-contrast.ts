// WCAG 1.4.11 for the lamps, from what the browser computes instead of from a screenshot: the colours
// of a lamp's gradient layers, its rings and what is behind it (getComputedStyle), as plain data that
// these functions turn into contrast ratios. A capture can come out flat on a slow machine (the lamp
// moved or was drawn again between measuring and capturing); computed styles cannot.

export type Rgba = [r: number, g: number, b: number, a: number];

/** `rgb(…)`, `rgba(…)` or `color(srgb …)` as Chrome writes computed colours. */
export function parseColor(text: string): Rgba {
  // color-mix() and friends come back as color(srgb r g b / a), the channels from 0 to 1.
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+%?))?\s*\)$/.exec(text.trim());
  if (srgb) {
    const alpha = srgb[4] === undefined ? 1 : srgb[4].endsWith('%') ? Number.parseFloat(srgb[4]) / 100 : Number(srgb[4]);
    return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255, alpha];
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(text.trim());
  if (!m) throw new Error(`not a colour Chrome computes: ${text}`);
  const alpha = m[4] === undefined ? 1 : m[4].endsWith('%') ? Number.parseFloat(m[4]) / 100 : Number(m[4]);
  return [Number(m[1]), Number(m[2]), Number(m[3]), alpha];
}

/** Splits at commas outside parentheses. */
export function splitTop(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') depth--;
    else if (text[i] === ',' && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  if (text.slice(from).trim()) parts.push(text.slice(from).trim());
  return parts;
}

export interface Stop {
  color: Rgba;
  /** Where it sits, as written (`34%`, `0px`), or null. */
  at: string | null;
}

export interface Layer {
  kind: string;
  stops: Stop[];
}

/** A colour as Chrome computes it, in a gradient or a shadow: rgb(), rgba(), or color(srgb …) from color-mix(). */
const COLOUR = String.raw`rgba?\([^)]*\)|color\(srgb[^)]*\)`;

/** The gradient layers of a computed `background-image`, top layer first; `none` is no layers. */
export function parseLayers(backgroundImage: string): Layer[] {
  if (backgroundImage.trim() === 'none' || backgroundImage.trim() === '') return [];
  return splitTop(backgroundImage).map((layer) => {
    const m = /^([\w-]+)\((.*)\)$/s.exec(layer);
    if (!m) throw new Error(`not a gradient: ${layer}`);
    const stops: Stop[] = [];
    for (const arg of splitTop(m[2]!)) {
      const c = new RegExp(`^(${COLOUR})\\s*(.*)$`).exec(arg);
      if (c) stops.push({ color: parseColor(c[1]!), at: c[2]!.trim() || null });
    }
    return { kind: m[1]!, stops };
  });
}

export interface Ring {
  color: Rgba;
  blur: number;
  spread: number;
  inset: boolean;
}

/** The shadows of a computed `box-shadow`; `none` is no shadows. */
export function parseShadows(boxShadow: string): Ring[] {
  if (boxShadow.trim() === 'none') return [];
  return splitTop(boxShadow).map((shadow) => {
    const c = new RegExp(`(${COLOUR})`).exec(shadow);
    if (!c) throw new Error(`no colour in shadow: ${shadow}`);
    const rest = shadow.replace(c[1]!, '').replace('inset', '');
    const lengths = rest.trim().split(/\s+/).map((v) => Number.parseFloat(v));
    return { color: parseColor(c[1]!), blur: lengths[2] ?? 0, spread: lengths[3] ?? 0, inset: shadow.includes('inset') };
  });
}

const linear = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const luminance = ([r, g, b]: Rgba) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

/** WCAG contrast ratio of two opaque colours. */
export function ratio(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi! + 0.05) / (lo! + 0.05);
}

/** `top` laid over the opaque `below`. */
export function over(top: Rgba, below: Rgba): Rgba {
  const a = top[3];
  return [top[0] * a + below[0] * (1 - a), top[1] * a + below[1] * (1 - a), top[2] * a + below[2] * (1 - a), 1];
}

/** What the browser computed for a lamp and the elements around it (see lampFactsScript). */
export interface LampFacts {
  display: string;
  visibility: string;
  opacity: number;
  width: number;
  height: number;
  backgroundImage: string;
  backgroundColor: string;
  boxShadow: string;
  /** Its outline: a ring apart from the face when drawn at an offset. */
  outlineStyle: string;
  outlineWidth: number;
  outlineColor: string;
  outlineOffset: number;
  /** The lamp's own padding: its face is clipped to the content box, so a ring at its edge can have a gap to it. Left out: none. */
  paddingTop?: number;
  /** ::before and ::after; `top` is where its box starts, negative out past the lamp's edge. */
  pseudos: Array<{ content: string; opacity: number; backgroundColor: string; display: string; borderStyle: string; borderWidth: number; borderColor: string; top: number }>;
  /** From the lamp's parent up to the root. */
  behind: Array<{ backgroundColor: string; backgroundImage: string }>;
}

/** Runs in the page: the facts of the lamp `lamp` evaluates to, as JSON. */
export const lampFactsScript = (lamp: string) => `JSON.stringify((() => {
  const el = ${lamp};
  const read = (e, pseudo) => { const c = getComputedStyle(e, pseudo); return { content: c.content, opacity: Number(c.opacity), backgroundColor: c.backgroundColor, display: c.display, borderStyle: c.borderTopStyle, borderWidth: Number.parseFloat(c.borderTopWidth) || 0, borderColor: c.borderTopColor, top: Number.parseFloat(c.top) || 0 }; };
  const c = getComputedStyle(el);
  const behind = [];
  for (let e = el.parentElement; e; e = e.parentElement) {
    const s = getComputedStyle(e);
    behind.push({ backgroundColor: s.backgroundColor, backgroundImage: s.backgroundImage });
  }
  return {
    display: c.display, visibility: c.visibility, opacity: Number(c.opacity),
    width: Number.parseFloat(c.width), height: Number.parseFloat(c.height),
    backgroundImage: c.backgroundImage, backgroundColor: c.backgroundColor, boxShadow: c.boxShadow,
    outlineStyle: c.outlineStyle, outlineWidth: Number.parseFloat(c.outlineWidth) || 0, outlineColor: c.outlineColor, outlineOffset: Number.parseFloat(c.outlineOffset) || 0, paddingTop: Number.parseFloat(c.paddingTop) || 0,
    pseudos: [read(el, '::before'), read(el, '::after')], behind,
  };
})())`;

const WHITE: Rgba = [255, 255, 255, 1];

/**
 * Every colour that can be behind the lamp: the nearest element with a background decides, and a
 * gradient counts with each of its stops (the lamp may sit on any of them). Translucent colours lie
 * over whatever is behind them.
 */
export function colorsBehind(behind: LampFacts['behind'], from = 0): Rgba[] {
  if (from >= behind.length) return [WHITE];
  const node = behind[from]!;
  const own: Rgba[] = [parseColor(node.backgroundColor), ...parseLayers(node.backgroundImage).flatMap((layer) => layer.stops.map((s) => s.color))];
  const solid = own.filter((c) => c[3] > 0);
  if (solid.length === 0) return colorsBehind(behind, from + 1);
  if (solid.every((c) => c[3] === 1)) return solid;
  const below = colorsBehind(behind, from + 1);
  return solid.flatMap((c) => below.map((b) => over(c, b)));
}

/** A reason the lamp cannot be seen at all, or null. */
export function hidden(facts: LampFacts): string | null {
  if (facts.display === 'none') return 'display: none';
  if (facts.visibility !== 'visible') return `visibility: ${facts.visibility}`;
  if (facts.opacity < 0.99) return `opacity ${facts.opacity}`;
  if (!(facts.width > 0 && facts.height > 0)) return `size ${facts.width}x${facts.height}`;
  return null;
}

/**
 * What fills a lamp's face: nothing (`empty`, a ring alone), all of it (`full`), part of it (`half`),
 * stripes (`striped`), a face with a dot in its middle (`dotted`, as the working lamp had until
 * 2026-11-12), or a full face cut by a bar through its middle (`barred`, the Fails look).
 */
export type Face = 'empty' | 'full' | 'half' | 'striped' | 'dotted' | 'barred';

/**
 * The colour of a bar across the face: a top linear-gradient layer clear at both ends and solid between them, over a
 * face of its own below. Null for any other face.
 */
function barOf(layers: Layer[]): Rgba | null {
  const [top, ...below] = layers;
  if (!top || below.length === 0 || top.kind !== 'linear-gradient' || top.stops.length < 3) return null;
  const solid = top.stops.slice(1, -1);
  if (top.stops[0]!.color[3] !== 0 || top.stops.at(-1)!.color[3] !== 0 || solid.some((s) => s.color[3] < 1)) return null;
  return solid[0]!.color;
}

/** How a barred face's bar stands out from the face it cuts: against the face's worst stop. 0 when the face has no bar. */
export function barContrast(facts: LampFacts): number {
  const layers = parseLayers(facts.backgroundImage);
  const bar = barOf(layers);
  if (!bar) return 0;
  const face = layers.slice(1).flatMap((l) => l.stops.map((s) => s.color)).filter((c) => c[3] > 0);
  return face.length ? Math.min(...face.map((c) => ratio(bar, c))) : 0;
}

export interface Shape {
  /** Why the lamp cannot be seen at all, or null. */
  problem: string | null;
  face: Face;
  /** A ring at its edge: a box-shadow with no blur and a spread, in a colour that is not transparent. */
  ring: boolean;
  /**
   * A ring apart from the face, with a gap between them: an outline drawn at an offset, or a ::before or
   * ::after whose border lies out past the lamp's edge.
   */
  halo: boolean;
}

/** The rings ::before and ::after draw with a border: its colour, and the gap to the lamp's edge. */
function pseudoRings(facts: LampFacts): Array<{ color: Rgba; gap: number }> {
  return facts.pseudos
    .filter((p) => p.content !== 'none' && p.display !== 'none' && p.opacity > 0 && p.borderStyle !== 'none' && p.borderWidth > 0)
    .map((p) => ({ color: parseColor(p.borderColor), gap: (facts.paddingTop ?? 0) - p.top - p.borderWidth }))
    .filter((r) => r.color[3] > 0);
}

/**
 * A lamp's shape, without its colours and without motion: what tells its state to someone who cannot
 * tell the colours apart, or sees the page still (reduced motion, calm). Read from the computed styles,
 * like its contrast.
 */
export function shapeOf(facts: LampFacts): Shape {
  const gone = hidden(facts);
  if (gone) return { problem: `the lamp is not visible: ${gone}`, face: 'empty', ring: false, halo: false };
  const layers = parseLayers(facts.backgroundImage);
  const own = parseColor(facts.backgroundColor);
  let face: Face;
  if (layers.length === 0) face = own[3] > 0 ? 'full' : 'empty';
  else if (layers.some((l) => l.kind.startsWith('repeating-'))) face = 'striped';
  else if (barOf(layers)) face = 'barred';
  else if (layers.length > 1 && layers[0]!.stops.some((s) => s.color[3] === 0)) face = 'dotted';
  else {
    const stops = layers.flatMap((l) => l.stops);
    const clear = stops.filter((s) => s.color[3] === 0).length;
    face = clear === 0 || own[3] === 1 ? 'full' : clear === stops.length ? 'empty' : 'half';
  }
  const ring = parseShadows(facts.boxShadow).some((r) => r.blur === 0 && r.spread > 0 && r.color[3] > 0);
  const outlined = facts.outlineStyle !== 'none' && facts.outlineWidth > 0 && facts.outlineOffset > 0 && parseColor(facts.outlineColor)[3] > 0;
  // A gap of a pixel or more: Chrome draws a 1.5 px border 1 px wide on a 1x screen.
  const halo = outlined || pseudoRings(facts).some((r) => r.gap >= 1);
  return { problem: null, face, ring, halo };
}

/** The brightest colour of a lamp's face (its gradients' stops, or its own colour), as a luminance. */
export function faceLight(facts: LampFacts): number {
  const colours = [parseColor(facts.backgroundColor), ...parseLayers(facts.backgroundImage).flatMap((l) => l.stops.map((s) => s.color))].filter((c) => c[3] > 0);
  return Math.max(0, ...colours.map(luminance));
}

/**
 * How a lamp stands out from what is behind it: the best of its outline candidates (the edge of its
 * face, which is the face gradient's last stop; each ring of its box-shadow that has no blur, inside
 * the edge or outside it; its outline; and a ring ::before or ::after draws), against the worst colour
 * behind it. A glow is no outline,
 * nor is an inset shade with a blur. 0 when there is nothing to see or the lamp is hidden.
 */
export function outlineOf(facts: LampFacts): number {
  if (hidden(facts)) return 0;
  const layers = parseLayers(facts.backgroundImage);
  const edge = layers.at(-1)?.stops.at(-1)?.color;
  const candidates: Rgba[] = [];
  if (edge) candidates.push(edge);
  const own = parseColor(facts.backgroundColor);
  if (!edge && own[3] > 0) candidates.push(own);
  for (const ring of parseShadows(facts.boxShadow)) if (ring.blur === 0 && ring.spread > 0 && ring.color[3] > 0) candidates.push(ring.color);
  if (facts.outlineStyle !== 'none' && facts.outlineWidth > 0) {
    const outline = parseColor(facts.outlineColor);
    if (outline[3] > 0) candidates.push(outline);
  }
  for (const ring of pseudoRings(facts)) candidates.push(ring.color);
  if (candidates.length === 0) return 0;
  return Math.min(...colorsBehind(facts.behind).map((bg) => Math.max(...candidates.map((c) => ratio(over(c, bg), bg)))));
}
