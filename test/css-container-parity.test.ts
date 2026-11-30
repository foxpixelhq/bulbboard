// The middle panel's phone layout is written twice in public/styles.css: once under the window's own
// @media (max-width: …) and once, right after it, under @container middle (…) for a panel the terminal
// dock has narrowed (CSS cannot share one rule list between the two). The copy must stay the same
// rules: a change made to one and not the other would give the phone and a narrow panel different layouts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');

/** The top-level blocks that open with `header`, as { header, body, at } (nesting is one level: a block's rules). */
function blocks(): Array<{ header: string; body: string; at: number }> {
  const out: Array<{ header: string; body: string; at: number }> = [];
  const open = /^(@media [^{]+|@container [^{]+) \{$/gm;
  for (let m = open.exec(css); m; m = open.exec(css)) {
    const start = m.index + m[0].length;
    const end = css.indexOf('\n}\n', start);
    out.push({ header: m[1]!, body: css.slice(start, end), at: m.index });
  }
  return out;
}

describe('the middle panel’s container rules repeat the phone rules', () => {
  const all = blocks();
  const copies = all.filter((b) => b.header.startsWith('@container middle'));

  it('has copies at all', () => {
    assert.ok(copies.length >= 10, `${copies.length} @container middle blocks`);
  });

  for (const copy of copies) {
    const line = css.slice(0, copy.at).split('\n').length;
    it(`${copy.header} at line ${line} is the @media block before it`, () => {
      const media = all.filter((b) => b.header.startsWith('@media (max-width') && b.at < copy.at).at(-1);
      assert.ok(media, 'a @media (max-width) block before it');
      assert.equal(copy.body, media.body);
    });
  }
});
