// Links from the README, SECURITY.md and the page to docs/security-model.md must name a heading that
// exists there (GitHub's anchor: lower case, punctuation dropped, spaces to hyphens). The page's link is
// a full github.com URL, so it is checked against the file too.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s/g, '-');

function anchors(file: string): Set<string> {
  const found = new Set<string>();
  for (const line of read(file).split('\n')) {
    const m = /^#{1,6}\s+(.*)$/.exec(line);
    if (m) found.add(slug(m[1]!.replace(/[`*_]/g, '')));
  }
  return found;
}

const TARGET = 'docs/security-model.md';

describe('links to the security model', () => {
  const sources = ['README.md', 'SECURITY.md', 'public/status.js', 'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'docs/cli.md', 'docs/install.md', 'docs/mac-app.md', 'docs/settings.md', 'docs/updates.md'];

  it('the file exists and SECURITY.md is the reporting policy, not the model', () => {
    assert.ok(existsSync(new URL(`../${TARGET}`, import.meta.url)));
    assert.match(read('SECURITY.md'), /private vulnerability reporting/i);
    assert.match(read('SECURITY.md'), /within 7 days/);
  });

  it('every link to it that has an anchor points at a heading that exists', () => {
    const have = anchors(TARGET);
    let checked = 0;
    for (const file of sources) {
      for (const m of read(file).matchAll(/security-model\.md#([A-Za-z0-9_-]+)/g)) {
        checked++;
        assert.ok(have.has(m[1]!), `${file} links to ${TARGET}#${m[1]}, which has no such heading (has: ${[...have].join(', ')})`);
      }
    }
    assert.ok(checked >= 5, `expected the README and the page to link to the model's sections, found ${checked}`);
  });

  it('nothing links to a SECURITY.md anchor any more (the sections moved)', () => {
    for (const file of [...sources, 'docs/updates.md']) {
      assert.doesNotMatch(read(file), /SECURITY\.md#/, `${file} links to a section that SECURITY.md no longer has`);
    }
  });

  it('the README anchors it uses for the model also exist in the README', () => {
    const have = anchors('README.md');
    for (const m of read(TARGET).matchAll(/README\.md#([A-Za-z0-9_-]+)/g)) {
      assert.ok(have.has(m[1]!), `${TARGET} links to README.md#${m[1]}, which has no such heading`);
    }
  });
});

describe('third-party licences', () => {
  it('the demo build carries xterm and its addon with their licence files', async () => {
    const { mkdtemp, rm, readFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const { buildDemo } = await import('../scripts/build-demo.ts');
    const dir = await mkdtemp(path.join(tmpdir(), 'sb-demo-'));
    try {
      const out = await buildDemo(path.join(dir, 'demo'));
      for (const name of ['xterm-LICENSE.txt', 'addon-fit-LICENSE.txt']) {
        assert.match(await readFile(path.join(out, 'vendor', name), 'utf8'), /Permission is hereby granted/);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('THIRD_PARTY_NOTICES.md lists every runtime dependency', () => {
    const dependencies = Object.keys(JSON.parse(read('package.json')).dependencies as Record<string, string>);
    const notices = read('THIRD_PARTY_NOTICES.md');
    for (const name of dependencies) assert.ok(notices.includes(`[${name}]`), `THIRD_PARTY_NOTICES.md lacks ${name}`);
    assert.ok(existsSync(new URL('../public/archivo-OFL.txt', import.meta.url)));
  });

  it('THIRD_PARTY_NOTICES.md gives each package the version package-lock.json installs', () => {
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> };
    const rows = [...read('THIRD_PARTY_NOTICES.md').matchAll(/^\| \[([^\]]+)\]\([^)]*\) \| ([^ |]+) \|/gm)];
    assert.ok(rows.length >= 6, `found ${rows.length} package rows`);
    for (const [, name, version] of rows) {
      const locked = lock.packages[`node_modules/${name}`]?.version;
      assert.equal(version, locked, `THIRD_PARTY_NOTICES.md says ${name} ${version}, package-lock.json installs ${locked}`);
    }
  });
});
