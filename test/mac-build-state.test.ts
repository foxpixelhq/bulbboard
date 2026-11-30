// The Mac app decides from file dates whether a newer build of itself is on disk (mac/Bulbboard.swift,
// the "Build" block): newer than the running binary, and complete and quiet, or still being written.
// The block is compiled as it is, with a main that prints the decision for the dates it is given.
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = path.join(import.meta.dirname, '..');
const swiftc = ['/usr/bin/swiftc', '/usr/local/bin/swiftc'].find((p) => existsSync(p)) ?? null;
const skip = swiftc ? false : 'no swiftc here';

describe('mac app: is a newer build on disk', { skip }, () => {
  let dir = '';
  let binary = '';
  before(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'mac-build-state-'));
    const swift = readFileSync(path.join(ROOT, 'mac', 'Bulbboard.swift'), 'utf8');
    const start = swift.indexOf('// Build: begin');
    const end = swift.indexOf('// Build: end');
    assert.ok(start > 0 && end > start, 'mac/Bulbboard.swift has the Build block');
    // Arguments: launched executable plist signature now, in seconds; "-" is a missing file.
    writeFileSync(
      path.join(dir, 'main.swift'),
      `import Foundation\n${swift.slice(start, end)}\n` +
        'let a = CommandLine.arguments\n' +
        'func d(_ s: String) -> Date? { s == "-" ? nil : Date(timeIntervalSince1970: Double(s)!) }\n' +
        'let files = BundleFiles(executable: d(a[2]), infoPlist: d(a[3]), signature: d(a[4]))\n' +
        'print(buildState(launched: d(a[1])!, files: files, now: d(a[5])!))\n',
    );
    binary = path.join(dir, 'state');
    const tmp = path.join(dir, 'tmp');
    mkdirSync(tmp);
    await run(swiftc!, ['-o', binary, path.join(dir, 'main.swift')], { timeout: 120_000, env: { ...process.env, TMPDIR: tmp } });
  });
  after(() => rmSync(dir, { recursive: true, force: true }));

  const state = async (launched: number, exe: number | '-', plist: number | '-', sig: number | '-', now: number) =>
    (await run(binary, [launched, exe, plist, sig, now].map(String))).stdout.trim();

  it('the same executable is current', async () => {
    assert.equal(await state(1000, 1000, 1000, 1000, 9999), 'current');
  });
  it('an older or missing executable is current: nothing to relaunch into', async () => {
    assert.equal(await state(1000, 900, 900, 900, 9999), 'current');
    assert.equal(await state(1000, '-', '-', '-', 9999), 'current');
  });
  it('a newer, complete bundle that has been quiet for a while is newer', async () => {
    assert.equal(await state(1000, 2000, 2000, 2001, 2010), 'newer');
  });
  it('a newer executable without Info.plist or the signature is still being built', async () => {
    assert.equal(await state(1000, 2000, '-', '-', 9999), 'building');
    assert.equal(await state(1000, 2000, 2000, '-', 9999), 'building');
    assert.equal(await state(1000, 2000, '-', 2001, 9999), 'building');
  });
  it('a complete bundle written a moment ago is still building (size and dates not settled)', async () => {
    assert.equal(await state(1000, 2000, 2000, 2001, 2003), 'building');
  });
  it('the code signature, written last, counts for the quiet time', async () => {
    assert.equal(await state(1000, 2000, 2000, 2008, 2010), 'building');
    assert.equal(await state(1000, 2000, 2000, 2008, 2013), 'newer');
  });
});
