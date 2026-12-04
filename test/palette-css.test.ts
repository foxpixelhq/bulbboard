// public/palette.css is the one source of the colour palette: the website copies it
// verbatim, so a colour that is defined in public/styles.css instead is a colour the website never gets.
// This holds that: no colour custom property is declared outside palette.css, and the page loads
// palette.css before styles.css. Component variables that only point at palette tokens (var(--gold)) are
// fine; what is not is a literal colour, or a token's own name, set again somewhere else.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const read = (name: string) => readFileSync(path.join(publicDir, name), 'utf8');

interface Declaration {
  /** The enclosing rules' selectors, outermost first ("@media (...) > :root"). */
  where: string;
  name: string;
  value: string;
}

/** Every custom property declared in a piece of CSS, with the rule it sits in. Comments are skipped. */
function customProperties(css: string): Declaration[] {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Declaration[] = [];
  const stack: string[] = [];
  let buffer = '';
  const take = () => {
    const match = /^\s*(--[\w-]+)\s*:([\s\S]*)$/.exec(buffer);
    if (match) found.push({ where: stack.join(' > '), name: match[1]!, value: match[2]!.trim().replace(/\s+/g, ' ') });
    buffer = '';
  };
  for (const char of source) {
    if (char === '{') {
      stack.push(buffer.trim().replace(/\s+/g, ' '));
      buffer = '';
    } else if (char === '}') {
      take();
      stack.pop();
    } else if (char === ';') take();
    else buffer += char;
  }
  return found;
}

/** A colour written out in a value: #hex, or one of the colour functions. */
const COLOUR_LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;

/**
 * Custom properties outside palette.css that may hold a literal colour, because they are not palette
 * tokens: the per-state internals of one component. Each is a decision, with its reason; do not add a
 * colour that belongs to every state or theme of the page: that goes to palette.css.
 */
const NOT_PALETTE: Record<string, string> = {
  '--edge': "a lamp's own band colour, set once per state in the .lamp rules",
  '--glow': "a lamp's own glow, set once per state in the .lamp rules",
};

/** The files the page loads its CSS from: every public/*.css but the palette, and the page's own <style>. */
function stylesOutsidePalette(): Array<{ file: string; css: string }> {
  const sheets = readdirSync(publicDir)
    .filter((name) => name.endsWith('.css') && name !== 'palette.css')
    .map((name) => ({ file: `public/${name}`, css: read(name) }));
  const inline = [...read('index.html').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => ({ file: 'public/index.html <style>', css: m[1]! }));
  return [...sheets, ...inline];
}

describe('the colour palette has one source', () => {
  const palette = customProperties(read('palette.css'));
  const tokens = new Set(palette.map((d) => d.name));

  it('palette.css defines the default theme, the system light scheme and the [data-theme] blocks', () => {
    for (const name of ['--gold', '--mauve', '--night', '--panel', '--ink', '--line', '--model-opus', '--model-fable', '--origin-web', '--lamp-call-ring']) {
      assert.ok(tokens.has(name), `${name} is defined in public/palette.css`);
    }
    const wheres = new Set(palette.map((d) => d.where));
    assert.ok(wheres.has(':root'), 'the default theme');
    assert.ok([...wheres].some((w) => w.startsWith('@media (prefers-color-scheme: light)')), 'the system light scheme');
    assert.ok([...wheres].some((w) => w.startsWith(":root[data-theme='light']")), 'the light theme');
  });

  it('no colour custom property is defined outside palette.css', () => {
    const stray: string[] = [];
    for (const { file, css } of stylesOutsidePalette()) {
      for (const d of customProperties(css)) {
        if (NOT_PALETTE[d.name] !== undefined) continue;
        if (tokens.has(d.name)) stray.push(`${file}: ${d.name} (a palette token) is set in "${d.where}"`);
        else if (COLOUR_LITERAL.test(d.value)) stray.push(`${file}: ${d.name}: ${d.value} in "${d.where}" is a colour literal`);
      }
    }
    assert.deepEqual(stray, [], 'move these into public/palette.css, or name them in NOT_PALETTE with the reason');
  });

  it('every NOT_PALETTE name is still used, so the list cannot keep a variable that is gone', () => {
    const used = new Set(stylesOutsidePalette().flatMap(({ css }) => customProperties(css).map((d) => d.name)));
    for (const name of Object.keys(NOT_PALETTE)) assert.ok(used.has(name), `${name} is no longer declared: remove it from NOT_PALETTE`);
  });

  it('the three lamp looks are palette tokens, and styles.css only uses them: no copy of the Calling or Working values', () => {
    for (const name of ['--lamp-busy-face', '--lamp-busy-edge', '--lamp-call-face', '--lamp-call-face-hi', '--lamp-call-face-lo', '--lamp-call-edge', '--lamp-call-pulse']) {
      assert.ok(tokens.has(name), `${name} is defined in public/palette.css`);
    }
    const css = read('styles.css');
    for (const copy of ['#ffe6e6', '#c24e5a', '#f07b84', '#e9b96a', '#fff7e6', '#c8934b', 'calling 1.6s']) {
      assert.equal(css.includes(copy), false, `${copy} is a lamp value of the palette: use its token (var(--lamp-…)) in styles.css`);
    }
    assert.ok(css.includes('animation: var(--lamp-call-pulse)'), 'a calling lamp pulses by the palette’s pulse');
  });

  it('the design system (docs/design-system.md) names every token of the palette and of the page’s :root', () => {
    const designSystem = readFileSync(new URL('../docs/design-system.md', import.meta.url), 'utf8');
    const pageTokens = customProperties(read('styles.css')).filter((d) => d.where === ':root').map((d) => d.name);
    assert.ok(pageTokens.includes('--gutter') && tokens.has('--lamp-call-ring'), 'reads the tokens it checks');
    const unnamed = [...new Set([...tokens, ...pageTokens])].filter((name) => !designSystem.includes(`\`${name}\``));
    assert.deepEqual(unnamed, [], 'a token is added without its row in docs/design-system.md, Tokens');
  });

  it('the page loads palette.css before styles.css', () => {
    const html = read('index.html');
    const palettePosition = html.indexOf('href="palette.css"');
    const stylesPosition = html.indexOf('href="styles.css"');
    assert.ok(palettePosition > -1, 'index.html links palette.css');
    assert.ok(palettePosition < stylesPosition, 'palette.css comes before styles.css, so the layout rules can use its tokens');
  });
});
