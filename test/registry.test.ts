// The npm registry's `latest` manifest, the one new network host of brew and npm installs (docs/security-model.md):
// what it is judged by, and what the request looks like.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { readFileSync } from 'node:fs';
import { REGISTRY_URL, TAP_FORMULA_URL, httpsGetText, judgeManifest, manifestFrom, parseFormula, parseManifest } from '../src/registry.ts';
import { hasSecurityGroup, parseChangelog } from '../src/updates.ts';

const manifest = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'bulbboard', version: '1.3.0', engines: { node: '>=24.3' }, bulbboard: { claudeCode: '2.1.330' }, dist: { tarball: 'https://example.invalid/x.tgz' }, ...over });
const ctx = { current: '1.2.0', nodeVersion: '24.11.0' };
const judge = (text: string, c = ctx) => {
  const parsed = parseManifest(text);
  return parsed.ok ? judgeManifest(parsed.manifest, c) : ({ kind: 'refused', reason: parsed.reason } as const);
};

describe('the registry manifest', () => {
  it('offers a higher plain version whose engines cover this Node, with the Claude Code it asks for', () => {
    const judged = judge(manifest());
    assert.equal(judged.kind, 'offer');
    assert.deepEqual(judged.kind === 'offer' && judged.manifest, { version: '1.3.0', node: '>=24.3', claudeCode: '2.1.330', lastSecurityFix: null });
    assert.equal(judged.kind === 'offer' && judged.security, 'unknown', 'a manifest without the field says nothing about security');
  });

  it('refuses a lower version, says nothing about an equal one', () => {
    const lower = judge(manifest({ version: '1.1.9' }));
    assert.equal(lower.kind, 'refused');
    assert.match(lower.kind === 'refused' ? lower.reason : '', /1\.1\.9.*older than.*1\.2\.0/s);
    assert.deepEqual(judge(manifest({ version: '1.2.0' })), { kind: 'current' });
  });

  it('refuses anything that is not a plain X.Y.Z: a pre-release, build metadata, a v, a range', () => {
    for (const bad of ['1.0.0-rc.1', '2.0.0-rc.1', '2.0.0+build', 'v2.0.0', '2', '^2.0.0', '02.0.0', '', '2.0.0 ']) {
      const judged = judge(manifest({ version: bad }));
      assert.equal(judged.kind, 'refused', JSON.stringify(bad));
      assert.match(judged.kind === 'refused' ? judged.reason : '', /plain X\.Y\.Z/, bad);
    }
    assert.equal(judge(manifest({ version: 3 })).kind, 'refused', 'not even a string');
  });

  it('refuses engines.node that does not cover the running Node, one it cannot read, or none', () => {
    const tooNew = judge(manifest({ engines: { node: '>=26' } }));
    assert.equal(tooNew.kind, 'refused');
    assert.match(tooNew.kind === 'refused' ? tooNew.reason : '', /1\.3\.0.*Node >=26.*24\.11\.0/s);
    const odd = judge(manifest({ engines: { node: 'lts/*' } }));
    assert.match(odd.kind === 'refused' ? odd.reason : '', /cannot read/);
    for (const engines of [{}, undefined, { node: 24 }]) {
      const none = judge(manifest({ engines }));
      assert.match(none.kind === 'refused' ? none.reason : 'offered', /does not say which Node/);
    }
  });

  it('is not about the package it is not: another name, a list, text that is not JSON', () => {
    assert.equal(judge(manifest({ name: 'left-pad' })).kind, 'refused');
    assert.equal(judge('[]').kind, 'refused');
    assert.equal(judge('<html>').kind, 'refused');
    assert.equal(judge('').kind, 'refused');
  });

  it('ignores a claudeCode that is not a plain version, and keeps the reason short and one line', () => {
    const odd = parseManifest(manifest({ bulbboard: { claudeCode: '>=2.1' } }));
    assert.deepEqual(odd.ok && odd.manifest.claudeCode, null);
    const long = judge(manifest({ version: `9.9.9-${'x'.repeat(5000)}\nnew line` }));
    const reason = long.kind === 'refused' ? long.reason : '';
    assert.ok(reason.length < 200 && !reason.includes('\n'), reason);
  });

  it('reads a manifest it saved earlier the same way (the cache holds only these four fields)', () => {
    assert.deepEqual(manifestFrom({ version: '1.3.0', node: '>=24.3', claudeCode: null }), { version: '1.3.0', node: '>=24.3', claudeCode: null, lastSecurityFix: null }, 'a cache from before the field: unknown');
    assert.deepEqual(manifestFrom({ version: '1.3.0', node: '>=24.3', claudeCode: null, lastSecurityFix: '1.2.5' }), { version: '1.3.0', node: '>=24.3', claudeCode: null, lastSecurityFix: '1.2.5' });
    assert.equal(manifestFrom({ version: '1.3.0-rc.1', node: null, claudeCode: null }), null);
    assert.equal(manifestFrom('nope'), null);
  });
});

// The failure table of bulbboard.lastSecurityFix: the newest version that fixed something under Security, written
// by npm run release. Running 1.2.0, latest 1.3.0. Only a plain X.Y.Z that is not above latest is kept; kept or not,
// it never changes which version is offered, and what the page says is the fixed word Security, never this text.
describe("the tap's formula: the version a Homebrew install can get", () => {
  const url = (v: string) => `  url "https://github.com/foxpixelhq/bulbboard/releases/download/v${v}/bulbboard-${v}.tgz"`;
  const rb = (...lines: string[]) => ['class Bulbboard < Formula', '  desc "x"', ...lines, '  livecheck do', '    url :stable', '  end', 'end', ''].join('\n');
  it('reads the version of its url, or of a version line, and refuses anything else with the reason', () => {
    for (const [what, text, want] of [
      ['the url scripts/formula.rb.tmpl writes', rb(url('1.0.4'), '  sha256 "ab"'), { ok: true, version: '1.0.4' }],
      ['a version line before the url', rb('  version "1.0.5"', url('1.0.4')), { ok: true, version: '1.0.5' }],
      ['not a formula (a 404 page of GitHub)', '404: Not Found', /not the bulbboard formula/],
      ['another formula', rb(url('1.0.4')).replace('Bulbboard', 'Other'), /not the bulbboard formula/],
      ['no url and no version', rb('  sha256 "ab"'), /without a version Bulbboard can read/],
      ['a pre-release', rb(url('1.0.5-rc.1')), /bulbboard "1\.0\.5-rc\.1", which is not a plain X\.Y\.Z/],
      ['a version line with control characters, kept short and on one line', rb(`  version "1.0\u001b[31m${'9'.repeat(80)}"`), /^Homebrew's tap has bulbboard "1\.0 \[31m9{32}", which is not a plain/],
    ] as const) {
      const got = parseFormula(text);
      if ('version' in want) assert.deepEqual(got, want, what);
      else assert.match(got.ok ? 'ok' : got.reason, want, what);
    }
  });
});

describe('the registry manifest: lastSecurityFix', () => {
  const withFix = (value: unknown) => manifest({ bulbboard: { claudeCode: '2.1.330', lastSecurityFix: value } });
  const read = (value: unknown) => {
    const parsed = parseManifest(withFix(value));
    return parsed.ok ? parsed.manifest.lastSecurityFix : 'refused';
  };
  const security = (value: unknown, c = ctx) => {
    const judged = judge(withFix(value), c);
    return judged.kind === 'offer' ? judged.security : judged.kind;
  };

  it('is unknown when it is absent, in every shape of absent', () => {
    for (const bulbboard of [undefined, {}, { claudeCode: '2.1.330' }, null, 'text', [], { lastSecurityFix: undefined }]) {
      const parsed = parseManifest(manifest({ bulbboard }));
      assert.equal(parsed.ok && parsed.manifest.lastSecurityFix, null, JSON.stringify(bulbboard));
      const judged = judge(manifest({ bulbboard }));
      assert.equal(judged.kind === 'offer' && judged.security, 'unknown', JSON.stringify(bulbboard));
    }
    const top = judge(manifest({ lastSecurityFix: '1.3.0' }));
    assert.equal(top.kind === 'offer' && top.security, 'unknown', 'only bulbboard.lastSecurityFix counts');
  });

  it('is unknown when it is not a string', () => {
    for (const value of [1.3, 130, null, true, {}, [], ['1.3.0'], { version: '1.3.0' }]) {
      assert.equal(read(value), null, JSON.stringify(value));
      assert.equal(security(value), 'unknown', JSON.stringify(value));
    }
  });

  it('is unknown when it is not a plain X.Y.Z, a pre-release style one included', () => {
    for (const value of ['1.3', '1', '1.3.0-rc.1', '1.2.5-rc.1', '1.4.0-rc.1', '1.2.5+build', 'v1.2.5', '>=1.2.5', '^1.2.5', '01.2.5', '1.2.5 ', ' 1.2.5', '', '1.2.x', 'latest', '<script>1.2.5</script>', `1.2.5${'x'.repeat(5000)}\nnew line`]) {
      assert.equal(read(value), null, JSON.stringify(value).slice(0, 40));
      assert.equal(security(value), 'unknown', JSON.stringify(value).slice(0, 40));
    }
  });

  it('is no security fix in this update when it is equal to or below the running version', () => {
    assert.equal(read('1.2.0'), '1.2.0');
    assert.equal(security('1.2.0'), 'no', 'equal to running: the version that runs already has it');
    assert.equal(security('1.1.9'), 'no');
    assert.equal(security('0.1.0'), 'no');
  });

  it('is a security update when it is above the running version, up to and including latest', () => {
    assert.equal(read('1.2.1'), '1.2.1');
    assert.equal(security('1.2.1'), 'yes', 'just above running');
    assert.equal(security('1.2.5'), 'yes', 'between running and latest: a user who skips versions still sees it');
    assert.equal(read('1.3.0'), '1.3.0');
    assert.equal(security('1.3.0'), 'yes', 'equal to latest');
  });

  it('is unknown when it is above latest: a version this manifest is not', () => {
    for (const value of ['1.3.1', '1.4.0', '2.0.0', '99.99.99']) {
      assert.equal(read(value), null, value);
      assert.equal(security(value), 'unknown', value);
    }
  });

  it('never changes the version offered, the Node check or a refusal', () => {
    for (const value of ['1.2.5', '9.9.9', 'x', 7, { a: 1 }, undefined]) {
      const judged = judge(withFix(value));
      assert.equal(judged.kind === 'offer' && judged.manifest.version, '1.3.0', JSON.stringify(value));
      assert.equal(judge(withFix(value), { current: '1.3.0', nodeVersion: '24.11.0' }).kind, 'current');
      assert.equal(judge(withFix(value), { current: '1.4.0', nodeVersion: '24.11.0' }).kind, 'refused', 'older than what runs');
      assert.equal(judge(manifest({ engines: { node: '>=26' }, bulbboard: { lastSecurityFix: value } })).kind, 'refused', 'a Node it does not fit');
    }
  });

  it("starts this repository's history at its first release: an install of the version in package.json is not behind a fix, and the next release marks one", () => {
    const file = (name: string) => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
    const pkg = JSON.parse(file('package.json')) as { version: string; bulbboard: Record<string, unknown> };
    const released = parseChangelog(file('CHANGELOG.md')).filter((s) => s.version !== 'Unreleased');
    // The newest release that lists a Security fix, else the first release: the history has nothing before it.
    const expected = (released.find((s) => hasSecurityGroup([s])) ?? released.at(-1))?.version;
    assert.equal(pkg.bulbboard.lastSecurityFix, expected, 'no fix of a history this repository does not have');
    assert.equal('changelogAfter' in pkg.bulbboard, false, 'no cut of a history this repository does not have');
    const [major, minor, patch] = pkg.version.split('.').map(Number);
    const next = `${major}.${minor}.${patch! + 1}`;
    const served = (fix: unknown) => manifest({ version: next, bulbboard: { ...pkg.bulbboard, lastSecurityFix: fix } });
    const running = { current: pkg.version, nodeVersion: '24.11.0' };
    // What the registry serves for the next release without a Security group: it carries package.json's field.
    const plain = judge(served(pkg.bulbboard.lastSecurityFix), running);
    assert.equal(plain.kind === 'offer' && plain.security, 'no', 'an update that fixes nothing under Security');
    // And with one: npm run release writes that release's own version.
    const fixed = judge(served(next), running);
    assert.equal(fixed.kind === 'offer' && fixed.security, 'yes', 'an update that does');
    assert.equal(judge(served(next), { current: next, nodeVersion: '24.11.0' }).kind, 'current');
  });

  it('is judged against the running version with the same table when read back from the cache', () => {
    const cached = (value: unknown) => manifestFrom({ version: '1.3.0', node: '>=24.3', claudeCode: null, lastSecurityFix: value });
    assert.equal(cached('1.2.5')?.lastSecurityFix, '1.2.5');
    assert.equal(cached('1.3.1')?.lastSecurityFix, null, 'above latest, the cache too');
    assert.equal(cached('1.3.0-rc.1')?.lastSecurityFix, null);
    assert.equal(cached(12)?.lastSecurityFix, null);
    assert.equal(cached(undefined)?.lastSecurityFix, null);
  });
});

/** A fake of https.get: the request it was given, and the response it plays back. */
function fakeGet(play: { status?: number; chunks?: string[]; hang?: boolean; failWith?: string }) {
  const seen: Array<{ url: URL; options: Record<string, unknown> }> = [];
  const get = ((url: URL, options: Record<string, unknown>, callback: (res: Readable) => void) => {
    seen.push({ url, options });
    const req = Object.assign(new EventEmitter(), {
      destroyed: false,
      destroy(err?: Error) {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit('error', err));
      },
    });
    if (play.failWith) queueMicrotask(() => req.emit('error', new Error(play.failWith)));
    else if (!play.hang) {
      const res = Object.assign(Readable.from(play.chunks ?? ['{}']), { statusCode: play.status ?? 200 });
      queueMicrotask(() => callback(res));
    }
    return req;
  }) as never;
  return { get, seen };
}

describe('the request to the registry', () => {
  it('is one GET to registry.npmjs.org/bulbboard/latest with an Accept header and nothing that names you', async () => {
    const fake = fakeGet({ chunks: ['{"a":', '1}'] });
    const got = await httpsGetText(REGISTRY_URL, { timeoutMs: 1000, maxBytes: 1000, get: fake.get });
    assert.deepEqual(got, { status: 200, body: '{"a":1}' });
    assert.equal(fake.seen.length, 1);
    assert.equal(fake.seen[0]!.url.href, 'https://registry.npmjs.org/bulbboard/latest');
    // No User-Agent, cookie, authorization or proxy credentials; no agent that keeps a connection for the next request.
    assert.deepEqual(Object.keys(fake.seen[0]!.options.headers as object), ['accept']);
    assert.equal(fake.seen[0]!.options.agent, false);
    assert.equal(REGISTRY_URL, 'https://registry.npmjs.org/bulbboard/latest');
  });

  it("goes only to that host and the tap's formula over https, with no credentials in the address", async () => {
    const tap = TAP_FORMULA_URL;
    assert.equal(tap, 'https://raw.githubusercontent.com/foxpixelhq/homebrew-tap/main/Formula/bulbboard.rb');
    for (const url of [
      'http://registry.npmjs.org/bulbboard/latest',
      'https://registry.npmjs.org.evil.test/bulbboard/latest',
      'https://user:pw@registry.npmjs.org/bulbboard/latest',
      'file:///etc/passwd',
      'nonsense',
      // Of GitHub's raw host, the tap's formula only: no other file, repo or branch, no other scheme or port.
      tap.replace('bulbboard.rb', 'other.rb'),
      tap.replace('/main/', '/evil/'),
      tap.replace('foxpixelhq', 'someone-else'),
      tap.replace('https:', 'http:'),
      tap.replace('githubusercontent.com', 'githubusercontent.com:8443'),
      tap.replace('https://', 'https://user:pw@'),
      `${tap}?x=1`,
    ]) {
      const fake = fakeGet({});
      await assert.rejects(httpsGetText(url, { timeoutMs: 1000, maxBytes: 1000, get: fake.get }), /refus|not a URL/, url);
      assert.equal(fake.seen.length, 0, `${url} is never requested`);
    }
    const fake = fakeGet({ chunks: ['class Bulbboard < Formula'] });
    assert.deepEqual(await httpsGetText(tap, { timeoutMs: 1000, maxBytes: 1000, get: fake.get }), { status: 200, body: 'class Bulbboard < Formula' });
    assert.deepEqual(Object.keys(fake.seen[0]!.options.headers as object), ['accept'], 'the same request: nothing that names you');
    assert.equal(fake.seen[0]!.options.agent, false);
  });

  it('hands a redirect back as a status instead of following it', async () => {
    const fake = fakeGet({ status: 302, chunks: [''] });
    assert.deepEqual(await httpsGetText(REGISTRY_URL, { timeoutMs: 1000, maxBytes: 1000, get: fake.get }), { status: 302, body: '' });
    assert.equal(fake.seen.length, 1);
  });

  it('stops reading an answer past the limit, gives up at the deadline, and passes a network error on', async () => {
    await assert.rejects(httpsGetText(REGISTRY_URL, { timeoutMs: 1000, maxBytes: 10, get: fakeGet({ chunks: ['0123456', '789abc'] }).get }), /larger than 10 bytes/);
    await assert.rejects(httpsGetText(REGISTRY_URL, { timeoutMs: 20, maxBytes: 10, get: fakeGet({ hang: true }).get }), /did not answer in time/);
    await assert.rejects(httpsGetText(REGISTRY_URL, { timeoutMs: 1000, maxBytes: 10, get: fakeGet({ failWith: 'getaddrinfo ENOTFOUND' }).get }), /ENOTFOUND/);
  });
});
