// The states a lamp can be in, and the look and the words of each (public/dom.js): one table, named once as a
// JSDoc union. Pure functions, tested without a browser. The page draws them (test/e2e/lamps.spec.ts).
// And the lamp component (docs/lamps.md): lamp() is the one way a lamp is drawn, it hides the lamp from a screen
// reader, and nothing else in public/ draws one.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
// @ts-expect-error: plain JavaScript served to the page, without types.
import { SESSION_WORDS, lamp, lampLook, lampWord, stateLabel } from '../public/dom.js';
import { unreadablePage } from '../src/icloud.ts';

const LOOKS = ['busy', 'waiting', 'failed', 'quiet'];
const words = SESSION_WORDS as Record<string, { look: string; word: string; label: string }>;

/** The members of the `LampState` union as dom.js writes it. */
function declaredStates(): string[] {
  const source = readFileSync(new URL('../public/dom.js', import.meta.url), 'utf8');
  const union = /@typedef \{([^}]*)\} LampState/.exec(source)?.[1] ?? assert.fail('dom.js names the LampState union');
  return [...union.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!);
}

describe('the states of a lamp', () => {
  it('are named once: the LampState union and the keys of SESSION_WORDS are the same', () => {
    assert.deepEqual(declaredStates().sort(), Object.keys(words).sort());
  });

  it('every state, quiet included, gives one of the four looks, and lampLook reads it from the table', () => {
    assert.ok('quiet' in words, 'quiet is a state');
    for (const [state, entry] of Object.entries(words)) {
      assert.ok(LOOKS.includes(entry.look), `${state} has a look: ${entry.look}`);
      assert.equal(lampLook(state), entry.look, `${state} is drawn as its table entry`);
      assert.ok(entry.word.length > 0 && entry.label.length > 0, `${state} has its word and its label`);
    }
  });

  it('calling is only what you must act on: a call, something to look at; Fails only what failed', () => {
    const calling = Object.entries(words).filter(([, e]) => e.look === 'waiting').map(([s]) => s).sort();
    assert.deepEqual(calling, ['waiting', 'warn']);
    assert.deepEqual(Object.entries(words).filter(([, e]) => e.look === 'failed').map(([s]) => s), ['bad'], 'Fails is only something failed (docs/design-system.md, the Fails look)');
    assert.deepEqual(Object.entries(words).filter(([, e]) => e.look === 'busy').map(([s]) => s), ['busy'], 'working is only busy');
  });

  it('a word that agrees with its label: the label says the word', () => {
    for (const [state, entry] of Object.entries(words)) {
      // On hold is the word of a session waiting on others: the same thing said in the label.
      if (state === 'others') continue;
      assert.ok(entry.label.toLowerCase().includes(entry.word.toLowerCase()), `${state}: "${entry.word}" is in "${entry.label}"`);
    }
    assert.equal(lampWord('interrupted'), 'API error', 'a turn ended on an API error is not called idle');
    assert.equal(stateLabel('interrupted'), 'Stopped on an API error');
  });

  it('an unknown state does not pass silently: it is drawn Quiet, and the console names it once', (t) => {
    const error = t.mock.method(console, 'error', () => {});
    assert.equal(lampLook('turquoise'), 'quiet');
    assert.equal(lampLook('turquoise'), 'quiet');
    assert.equal(lampLook('fuchsia'), 'quiet');
    const said = error.mock.calls.map((c) => String(c.arguments[0]));
    assert.equal(said.length, 2, 'once for each unknown state, not on every draw');
    assert.match(said[0]!, /unknown state "turquoise"/);
    assert.match(said[1]!, /unknown state "fuchsia"/);
    assert.equal(lampLook('idle'), 'quiet');
    assert.equal(error.mock.calls.length, 2, 'a known state says nothing');
  });
});

describe('the lamp component', () => {
  it('lamp() hides the lamp from a screen reader at every state and size: the word beside it says the state', () => {
    type Fake = { className: string; dataset: Record<string, string>; attrs: Record<string, string> };
    const real = Object.getOwnPropertyDescriptor(globalThis, 'document');
    const fake = {
      createElement: (): Fake & { setAttribute(name: string, value: string): void; addEventListener(): void; append(): void } => ({
        className: '',
        dataset: {},
        attrs: {},
        setAttribute(name, value) {
          this.attrs[name] = value;
        },
        addEventListener() {},
        append() {},
      }),
    };
    Object.defineProperty(globalThis, 'document', { value: fake, configurable: true, writable: true });
    try {
      for (const state of Object.keys(words)) {
        for (const size of ['', 'small', 'medium', 'tiny']) {
          const el = lamp(state, size) as Fake;
          assert.equal(el.attrs['aria-hidden'], 'true', `${state} ${size || 'normal'}: aria-hidden`);
          assert.equal(el.className, `lamp ${size}`.trim(), `${state} ${size || 'normal'}: the component's class and its size, nothing else`);
          assert.deepEqual(el.dataset, { state: words[state]!.look, activity: state }, `${state}: its look, and the state behind it for the word and the tests`);
        }
      }
    } finally {
      if (real) Object.defineProperty(globalThis, 'document', real);
      else delete (globalThis as { document?: unknown }).document;
    }
  });

  const read = (file: string) => readFileSync(new URL(`../public/${file}`, import.meta.url), 'utf8');
  const BLOCK = /\/\* lamp block: begin \*\/[\s\S]*?\/\* lamp block: end \*\//;
  /** What the rules around a lamp may set: where it stands and its size, never how it looks. */
  const POSITION = /^(?:position|inset(?:-[a-z]+)?|top|right|bottom|left|margin(?:-[a-z]+)?|align-self|justify-self|place-self|grid-(?:area|column|row)|flex|order|z-index|--size)$/;

  /** The innermost rules of a stylesheet, comments blanked: selector, declarations, line. */
  function rulesOf(css: string): Array<{ selector: string; body: string; line: number }> {
    const source = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
    return [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
      selector: m[1]!.trim().replace(/\s+/g, ' '),
      body: m[2]!,
      line: source.slice(0, m.index).split('\n').length,
    }));
  }

  /** What a rule draws of a lamp that only the component may: a round element with a ring band, the Quiet gradient, the pulse, a lamp token. */
  const COPIES: Array<[name: string, test: (body: string) => boolean]> = [
    ['a round element with a ring band', (b) => /border-radius:\s*50%/.test(b) && /box-shadow:[^;]*\b0 0 0 [^;,]*\d/.test(b)],
    ['the Quiet gradient', (b) => /radial-gradient\([^;]*(?:38% 32%|--lamp-(?:off|busy|call))/.test(b)],
    ['the pulse', (b) => /--lamp-call-pulse|animation:\s*calling\b/.test(b)],
    // The tokens of a look: face, edge, rim, pulse, dent. Two colours may be read anywhere, as plain colours of what is not a
    // lamp (the map's call, a task's line): --lamp-call-ring and --lamp-off-ring. So may the size tokens: a size is what the
    // rules around a lamp set.
    ['a lamp token', (b) => /--lamp-(?:off-hi|off-lo|busy|call-face|call-edge|call-pulse|rim|dent)/.test(b)],
  ];

  it('is the one place public/ draws a lamp: no rule outside the .lamp block has its ring, face, pulse or tokens, found by pattern and not by class name', () => {
    const css = read('styles.css');
    assert.equal(css.match(/lamp block: begin/g)?.length, 1, 'one lamp block in styles.css');
    const outside = css.replace(BLOCK, (m) => m.replace(/[^\n]/g, ' '));
    const found: string[] = [];
    for (const { selector, body, line } of rulesOf(outside)) {
      for (const [name, has] of COPIES) if (has(body)) found.push(`styles.css:${line} ${selector}: ${name}`);
    }
    assert.deepEqual(found, [], 'a lamp is drawn by the .lamp block alone: use lamp() and a size');
    for (const file of readdirSync(new URL('../public/', import.meta.url)).filter((f) => f.endsWith('.css') && f !== 'styles.css' && f !== 'palette.css')) {
      for (const { selector, body, line } of rulesOf(read(file))) for (const [name, has] of COPIES) assert.equal(has(body), false, `${file}:${line} ${selector}: ${name}`);
    }
  });

  /** What reads a ring colour outside the lamp block, as a plain colour of something that is not a lamp (docs/lamps.md, What is not a lamp). */
  const RING_READERS = [
    '.repo > details[open]::before',
    ".task[data-state='waiting-for-you']",
    '.route-out',
    '.metro-still .route-out',
    '.exchange-ring',
  ];

  it('has no alias of a lamp token and reads none outside the block but the sizes, and the two ring colours in the places that are not lamps', () => {
    // An alias (--board-socket-hi: var(--lamp-off-hi)) would carry a lamp's look out of the block unseen by the patterns above.
    const palette = read('palette.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const aliases = [...palette.matchAll(/(--[a-z-]+):\s*([^;]*var\(--lamp-[^;]*);/g)].filter((m) => !m[1]!.startsWith('--lamp-')).map((m) => `${m[1]}: ${m[2]}`);
    assert.deepEqual(aliases, [], 'a token outside the --lamp- family is not defined from a lamp token: give it its own value');
    const outside = read('styles.css').replace(BLOCK, (m) => m.replace(/[^\n]/g, ' '));
    const reads: string[] = [];
    const ringReaders: string[] = [];
    for (const { selector, body, line } of rulesOf(outside)) {
      for (const [, token] of body.matchAll(/var\((--lamp-[a-z-]+)/g)) {
        if (/^--lamp-(?:size|outer)-[a-z]+$/.test(token!)) continue;
        if (token === '--lamp-call-ring' || token === '--lamp-off-ring') ringReaders.push(selector);
        else reads.push(`styles.css:${line} ${selector}: ${token}`);
      }
    }
    assert.deepEqual(reads, [], 'only the size tokens and the two ring colours are read outside the block');
    assert.deepEqual([...new Set(ringReaders)].sort(), [...RING_READERS].sort(), 'the ring colours are read only by what is named in RING_READERS: add a place only when it is not a lamp, with the reason in docs/lamps.md');
  });

  it('is the one place the page that cannot load draws a lamp too: its own rules have no copy, and its lamps are the component\'s markup', () => {
    // The page carries the palette and the lamp block of the page's own files (src/icloud.ts, lampStyles); what is its own is the rest.
    const page = unreadablePage('why', '');
    const css = /<style>([\s\S]*?)<\/style>/.exec(page)![1]!;
    assert.ok(css.length > 100, 'the page has its own styles');
    const found: string[] = [];
    for (const { selector, body, line } of rulesOf(css)) {
      for (const [name, has] of COPIES) if (has(body)) found.push(`icloud.ts style:${line} ${selector}: ${name}`);
      if (/(?:^|[^-\w])\.lamp(?![-\w])/.test(selector)) for (const decl of body.split(';').map((d) => d.trim()).filter(Boolean)) if (!POSITION.test(decl.split(':')[0]!.trim())) found.push(`${selector}: ${decl}`);
    }
    assert.deepEqual(found, [], 'the page draws no lamp: it sets where the lamps stand and nothing more');
    const lamps = [...page.matchAll(/<(?:span|i|div)\b[^>]*\bclass="lamp[ "][^>]*>/g)].map((m) => m[0]);
    assert.ok(lamps.length >= 16 * 5, 'the board of lamps');
    assert.deepEqual([...new Set(lamps)], ['<span class="lamp small" data-state="waiting" aria-hidden="true">'], 'one markup: a small Calling lamp hidden from a screen reader, as lamp() writes it');
    assert.doesNotMatch(page, /<i[ >]/, 'no other element is a lamp');
  });

  it('has every size in whole pixels, and docs/lamps.md says each one: its token, face, ring and outer size', () => {
    const palette = read('palette.css');
    const px = (name: string) => /^(\d+)px$/.exec(new RegExp(`${name}:\\s*([^;]+);`).exec(palette)?.[1]?.trim() ?? '')?.[1] ?? assert.fail(`${name} is a whole number of pixels in palette.css`);
    const ring = Number(px('--lamp-ring'));
    const docs = readFileSync(new URL('../docs/lamps.md', import.meta.url), 'utf8');
    const sizes = ['normal', 'medium', 'small', 'tiny'];
    assert.deepEqual([...palette.matchAll(/--lamp-size-([a-z]+):/g)].map((m) => m[1]), sizes, 'the sizes of the tokens, biggest first, are the ones this test and the docs know');
    for (const size of sizes) {
      const face = Number(px(`--lamp-size-${size}`));
      const row = new RegExp(`\\| ${size} \\| \`--lamp-size-${size}\` \\| ${face} px \\| ${ring} px \\| ${face + 2 * ring} px \\|`);
      assert.match(docs, row, `docs/lamps.md has the row of the ${size} size: face ${face} px, ring ${ring} px, outer ${face + 2 * ring} px`);
      assert.ok(read('styles.css').includes(size === 'normal' ? '--size: var(--lamp-size-normal)' : `.lamp.${size} {\n  --size: var(--lamp-size-${size});`), `${size} is a rule of the lamp block`);
    }
  });

  it('has every look named in the design system: docs/design-system.md, Lamps, has a row for each', () => {
    const union = /@typedef \{([^}]*)\} LampLook/.exec(read('dom.js'))?.[1] ?? assert.fail('dom.js names the LampLook union');
    const looks = new Set([...union.matchAll(/'([a-z]+)'/g), ...read('styles.css').matchAll(/^\.lamp\[data-state='([a-z]+)'\]/gm)].map((m) => m[1]!));
    for (const look of LOOKS) assert.ok(looks.has(look), `reads the ${look} look of the union and of the lamp block`);
    const designSystem = readFileSync(new URL('../docs/design-system.md', import.meta.url), 'utf8');
    const lamps = /^## Lamps\n([^]*?)^## /m.exec(designSystem)?.[1] ?? assert.fail('docs/design-system.md has a Lamps section');
    for (const look of looks) assert.match(lamps, new RegExp(`^\\| [A-Z][a-z]+ \\| \`${look}\` \\|`, 'm'), `docs/design-system.md has the row of the ${look} look`);
    const listed = /`SESSION_WORDS` in `public\/dom\.js` defines:\s*([^]*?)\. A new state/.exec(designSystem)?.[1] ?? assert.fail('docs/design-system.md, Words, lists the lamps’ words');
    assert.deepEqual(listed.split(/,\s*/).sort(), Object.values(words).map((e) => e.word).sort(), 'the words of docs/design-system.md are every word of SESSION_WORDS');
  });

  it('lets the rules around a lamp set its position and its --size and nothing else', () => {
    const outside = read('styles.css').replace(BLOCK, (m) => m.replace(/[^\n]/g, ' '));
    const found: string[] = [];
    for (const { selector, body, line } of rulesOf(outside)) {
      const subjects = selector.split(',').map((s) => s.trim().split(/[\s>+~]+/).pop()!);
      if (!subjects.some((s) => /(?:^|[^-\w])\.lamp(?![-\w])|^\.lamp(?![-\w])/.test(s))) continue;
      for (const decl of body.split(';').map((d) => d.trim()).filter(Boolean)) {
        const property = decl.split(':')[0]!.trim();
        if (!POSITION.test(property)) found.push(`styles.css:${line} ${selector}: ${property}`);
      }
    }
    assert.deepEqual(found, [], 'only where a lamp stands and --size may be set from outside the block');
  });

  it('is drawn by lamp() in every script: no script builds a lamp element of its own, and index.html writes none (the legend is drawn by lamp() too)', () => {
    const scripts = readdirSync(new URL('../public/', import.meta.url)).filter((f) => f.endsWith('.js') && f !== 'dom.js');
    for (const file of scripts) {
      const source = read(file);
      assert.doesNotMatch(source, /class: *[`'"]lamp|className *= *[`'"]lamp|classList\.(?:add|toggle)\( *[`'"]lamp/, `${file} builds a lamp by hand: call lamp() from dom.js`);
      assert.doesNotMatch(source, /radial-gradient\([^)]*--lamp-|--lamp-(?:off-hi|off-lo|busy|call-face|call-edge|call-pulse|rim|dent)/, `${file} draws a lamp's face or reads its tokens`);
    }
    assert.deepEqual([...read('index.html').matchAll(/<[a-z]+\b[^>]*\bclass="(?:[^"]*\s)?lamp(?:\s[^"]*)?"[^>]*>/g)].map((m) => m[0]), [], 'index.html has no lamp markup: lamp() draws every lamp of the page, the legend included');
    assert.match(read('app.js'), /LEGEND\.map\(\(\[state, text\]\) => h\('li', \{\}, lamp\(state, 'small'\), text\)\)/, 'the legend is drawn by lamp()');
  });
});
