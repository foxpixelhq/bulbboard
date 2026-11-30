// npm 12 blocks the install scripts of dependencies unless package.json lists them in `allowScripts`.
// node-pty has one (it compiles itself where it has no prebuilt binary: Linux), so without an entry
// `npm ci` leaves it unbuilt and the first terminal fails to load the module. These tests keep the
// entry in step with the lock file, and the docs saying what a Linux install needs.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const pkg = JSON.parse(read('package.json')) as { allowScripts?: Record<string, boolean>; dependencies: Record<string, string> };
const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { hasInstallScript?: boolean; version?: string }> };

/** Dependencies (not the project itself) whose install scripts npm 12 would skip. */
const withInstallScripts = Object.entries(lock.packages)
  .filter(([key, p]) => key !== '' && p.hasInstallScript)
  .map(([key, p]) => ({ name: key.replace(/^.*node_modules\//, ''), version: p.version }));

/** npm's matching, as `npm install-scripts approve` writes it: `name` for any version, `name@1.2.3` pinned. */
function allowed(name: string, version: string | undefined): boolean | undefined {
  const policy = pkg.allowScripts ?? {};
  return policy[`${name}@${version}`] ?? policy[name];
}

describe('install scripts under npm 12', () => {
  it('allows the install script of node-pty, the one dependency that has one', () => {
    assert.deepEqual(withInstallScripts.map((p) => p.name), ['node-pty'], 'a new dependency with an install script needs a decision here and in allowScripts');
    assert.equal(allowed('node-pty', pkg.dependencies['node-pty']), true, 'allowScripts lists node-pty');
  });

  it('decides every dependency with an install script, so npm 12 never skips one silently', () => {
    for (const { name, version } of withInstallScripts) assert.notEqual(allowed(name, version), undefined, `${name}@${version} has an entry in allowScripts`);
  });

  it('tells a contributor on Linux which tools node-pty is compiled with', () => {
    for (const file of ['CONTRIBUTING.md']) {
      const text = read(file);
      for (const tool of ['python3', 'make', 'g++']) assert.ok(text.includes(tool), `${file} names ${tool}`);
    }
  });
});
