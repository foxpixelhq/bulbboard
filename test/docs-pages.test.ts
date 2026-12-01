// The documentation links to itself: README.md, SECURITY.md, CONTRIBUTING.md, CODE_OF_CONDUCT.md and every
// page in docs/. A link to a file in the repo must find the file, and a link with an anchor must name a
// heading the file has (GitHub's anchor: lower case, punctuation dropped, spaces to hyphens). When the
// README was split into pages, this is what keeps a moved section from leaving a link behind that goes
// nowhere. Links to other sites are not followed.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');

/** The headings of a Markdown text, outside code fences, as GitHub anchors. */
export function anchorsOf(text: string): Set<string> {
  const found = new Set<string>();
  let fenced = false;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) continue;
    const m = /^#{1,6}\s+(.*?)\s*#*$/.exec(line);
    if (m) found.add(slug(m[1]!.replace(/[`*_]/g, '').replace(/<[^>]*>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')));
  }
  return found;
}

/** Every `](target)` of a Markdown text outside code fences and inline code, with its line number. */
export function linksOf(text: string): { target: string; line: number }[] {
  const found: { target: string; line: number }[] = [];
  let fenced = false;
  text.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) return;
    const bare = line.replace(/`[^`]*`/g, '');
    for (const m of bare.matchAll(/\]\(([^)\s]+)\)/g)) found.push({ target: m[1]!, line: i + 1 });
    // HTML in the Markdown (the README's <img src="docs/images/phone.png">): a link to a file is checked the same.
    for (const m of bare.matchAll(/<(?:img|a)\b[^>]*?\b(?:src|href)="([^"\s]+)"/g)) found.push({ target: m[1]!, line: i + 1 });
  });
  return found;
}

/** What is wrong with the links of `file`: a missing file, or an anchor its file has no heading for. */
export function brokenLinks(file: string, texts: Map<string, string>, exists: (p: string) => boolean): string[] {
  const broken: string[] = [];
  const text = texts.get(file)!;
  for (const { target, line } of linksOf(text)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // https:, mailto:
    const [rawPath, anchor] = target.split('#') as [string, string | undefined];
    const dest = rawPath === '' ? file : path.posix.normalize(path.posix.join(path.posix.dirname(file), rawPath));
    if (!texts.has(dest) && !exists(dest)) {
      broken.push(`${file}:${line}: ${target} (no such file)`);
      continue;
    }
    if (anchor && dest.endsWith('.md')) {
      const body = texts.get(dest) ?? readFileSync(path.join(ROOT, dest), 'utf8');
      if (!anchorsOf(body).has(anchor)) broken.push(`${file}:${line}: ${target} (${dest} has no heading #${anchor})`);
    }
  }
  return broken;
}

const FILES = [
  'README.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'THIRD_PARTY_NOTICES.md',
  ...readdirSync(path.join(ROOT, 'docs'))
    .filter((f) => f.endsWith('.md'))
    .map((f) => `docs/${f}`),
];

const texts = new Map(FILES.map((f) => [f, readFileSync(path.join(ROOT, f), 'utf8')]));
const exists = (p: string) => existsSync(path.join(ROOT, p)) && (statSync(path.join(ROOT, p)).isFile() || statSync(path.join(ROOT, p)).isDirectory());

describe('the documentation links to itself', () => {
  it('every link to a file or a heading of the repo goes somewhere', () => {
    const broken = FILES.flatMap((f) => brokenLinks(f, texts, exists));
    assert.deepEqual(broken, []);
  });

  it('reads what it checks: pages, links and headings are found', () => {
    assert.ok(FILES.includes('docs/install.md') && FILES.includes('docs/cli.md'), 'the pages the README links to');
    const total = FILES.reduce((n, f) => n + linksOf(texts.get(f)!).length, 0);
    assert.ok(total > 80, `found ${total} links`);
    assert.ok(anchorsOf(texts.get('docs/cli.md')!).has('what-sessions-may-do'));
  });

  it('the README links every page of docs/ that is for readers', () => {
    const readme = texts.get('README.md')!;
    for (const f of FILES.filter((x) => x.startsWith('docs/') && !x.endsWith('test-strength.md'))) {
      assert.ok(readme.includes(`(${f})`), `README.md does not link ${f}`);
    }
  });

  describe('breaks on purpose', () => {
    const make = (extra: string) => new Map([...texts, ['README.md', `${texts.get('README.md')}\n${extra}\n`]]);
    it('a page that is not there', () => {
      assert.deepEqual(brokenLinks('README.md', make('[x](docs/nope.md)'), exists).length, 1);
    });
    it('an image in HTML that is not there', () => {
      const [first] = brokenLinks('README.md', make('<p><img src="docs/images/nope.png" alt="x" width="560" /></p>'), exists);
      assert.match(first ?? '', /docs\/images\/nope\.png \(no such file\)/);
    });
    it('a heading that is not there', () => {
      const [first] = brokenLinks('README.md', make('[x](docs/cli.md#no-such-heading)'), exists);
      assert.match(first ?? '', /docs\/cli\.md has no heading #no-such-heading/);
    });
    it('a link a README section used to have, into a README that no longer has the section', () => {
      const [first] = brokenLinks('docs/features.md', new Map([...texts, ['docs/features.md', '[x](../README.md#the-lamps)']]), exists);
      assert.match(first ?? '', /README\.md has no heading #the-lamps/);
    });
    it('links to other sites and links in code are left alone', () => {
      assert.deepEqual(brokenLinks('README.md', make('[x](https://example.com/nope#x) `[y](docs/nope.md)`\n```\n[z](docs/nope.md)\n```'), exists), []);
    });
  });
});
