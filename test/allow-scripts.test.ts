// package.json lists node-pty in allowScripts, pinned to the exact version (node-pty@1.1.0), so that npm
// approves the build script of the version that was reviewed and no other (a security review asked for
// it). A pin that no longer matches the installed version must never reach a
// user's install: npm then counts the package as unreviewed (a warning, and a hard error under
// strict-allow-scripts). So this test fails first, when the version is bumped without the pin.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

const read = (file: string) => JSON.parse(readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));

/** The node-pty versions the pin is held to, and the pin itself; null where there is none. */
export function nodePtyVersions(pkg: any, lock: any) {
  const pins = Object.keys(pkg.allowScripts ?? {}).filter((key) => key === 'node-pty' || key.startsWith('node-pty@'));
  return { dependency: pkg.dependencies?.['node-pty'] ?? null, locked: lock.packages?.['node_modules/node-pty']?.version ?? null, pins };
}

const HOW =
  'To update the pin after a node-pty bump: set "allowScripts" in package.json to {"node-pty@<new version>": true} ' +
  '(npm approve-scripts node-pty writes it), with the same version in "dependencies" and in package-lock.json (npm install).';

describe('allowScripts pins node-pty to the installed version', () => {
  const { dependency, locked, pins } = nodePtyVersions(read('package.json'), read('package-lock.json'));
  const pin = pins[0] ?? '';

  it('has exactly one node-pty entry, pinned (node-pty@x.y.z), not by name only', () => {
    assert.equal(pins.length, 1, `allowScripts needs one node-pty entry, found [${pins.join(', ')}]. ${HOW}`);
    assert.match(pin, /^node-pty@\d+\.\d+\.\d+$/, `the entry "${pin}" is not pinned to an exact version. ${HOW}`);
  });

  it('pins the version in package.json dependencies and in package-lock.json', () => {
    assert.match(dependency ?? '', /^\d+\.\d+\.\d+$/, 'dependencies.node-pty must be an exact version');
    assert.equal(pin, `node-pty@${locked}`, `allowScripts has "${pin}" but package-lock.json has node-pty ${locked}. ${HOW}`);
    assert.equal(pin, `node-pty@${dependency}`, `allowScripts has "${pin}" but package.json depends on node-pty ${dependency}. ${HOW}`);
  });

  it('allows the script (true), never denies it', () => {
    assert.equal(read('package.json').allowScripts[pin], true);
  });

  it('would catch a pin that differs (the check itself, on made-up files)', () => {
    const pkg = { dependencies: { 'node-pty': '1.2.0' }, allowScripts: { 'node-pty@1.1.0': true } };
    const lock = { packages: { 'node_modules/node-pty': { version: '1.2.0' } } };
    const found = nodePtyVersions(pkg, lock);
    assert.notEqual(found.pins[0], `node-pty@${found.locked}`);
    assert.notEqual(found.pins[0], `node-pty@${found.dependency}`);
  });
});
