// Version, range and changelog helpers of src/updates.ts at their edges. Each case closes a gap that
// scripts/mutation-check.ts found in test/updates.test.ts.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { changesBetween, inRange, lockDiffers, packageVersion, redact } from '../src/updates.ts';

describe('packageVersion', () => {
  it('takes only a version of the form X.Y.Z', () => {
    assert.equal(packageVersion('{"version":"1.2.3"}'), '1.2.3');
    assert.equal(packageVersion('{"version":"1.2"}'), null);
    assert.equal(packageVersion('{"version":"1.2.3-beta"}'), null);
  });
});

describe('inRange', () => {
  it('refuses a range it cannot read, so the update is refused too', () => {
    assert.equal(inRange('24.0.0', 'latest'), null);
    assert.equal(inRange('24.0.0', '>=24 latest'), null);
  });

  it('treats > and <= at the version itself the way npm does', () => {
    assert.equal(inRange('24.0.0', '>24.0.0'), false);
    assert.equal(inRange('24.0.1', '>24.0.0'), true);
    assert.equal(inRange('24.0.0', '<=24.0.0'), true);
    assert.equal(inRange('24.0.1', '<=24.0.0'), false);
  });

  it('matches an exact version only', () => {
    assert.equal(inRange('24.0.0', '=24.0.0'), true);
    assert.equal(inRange('24.0.1', '=24.0.0'), false);
    assert.equal(inRange('24.0.1', '24.0.0'), false);
  });

  it('keeps ^0.x inside its minor', () => {
    assert.equal(inRange('0.2.9', '^0.2.3'), true);
    assert.equal(inRange('0.3.0', '^0.2.3'), false);
    assert.equal(inRange('0.0.4', '^0.0.3'), false);
  });
});

describe('lockDiffers', () => {
  it('counts a lock file it cannot read as changed, so npm ci runs', () => {
    assert.equal(lockDiffers('not json', 'not json'), true);
    assert.equal(lockDiffers('{"version":"1.0.0","packages":{"":{"version":"1.0.0"}}}', '{"version":"2.0.0","packages":{"":{"version":"2.0.0"}}}'), false);
  });
});

describe('changesBetween', () => {
  it('shows at most 12 sections by default, newest first', () => {
    const text = Array.from({ length: 15 }, (_, i) => `## [0.${i + 1}.0] - 2026-01-01\n\n### Added\n\n- thing ${i + 1}\n`).join('\n');
    const sections = changesBetween(text, '0.0.1', '0.15.0');
    assert.equal(sections.length, 12);
    assert.equal(sections[0]?.version, '0.15.0');
  });
});

describe('redact', () => {
  it('removes the credentials of every URL in a text', () => {
    assert.equal(redact('fatal: https://user:secret@host/a and ssh://tok@host/b'), 'fatal: https://host/a and ssh://host/b');
  });
});
