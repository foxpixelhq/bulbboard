// npm run test:visual on a Mac in use (playwright.config.ts, test/visual/calm.ts). A full run with WebKit
// once took the WindowServer down and logged the person out, so outside CI WebKit runs only for the one spec
// PW_WEBKIT names, one browser at a time. And a run waits for a calm Mac before any browser starts, since
// under a load of 36-50 the suite failed without a change in the page.
import { execFileSync } from 'node:child_process';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import config, { projects, webkitSpec } from '../playwright.config.ts';
import { LOOK_EVERY_MS, waitForCalm } from './visual/calm.ts';
import { tabToEveryControl } from './visual/keyboard.ts';

/** The config as `npx playwright test` reads it on a Mac (no CI) with `env`: its workers and project names. */
function configWith(env: Record<string, string>): { workers: unknown; projects: string[] } {
  const { CI: _ci, PW_WEBKIT: _webkit, PW_WORKERS: _workers, ...rest } = process.env;
  const script = `const { default: c } = await import(${JSON.stringify(new URL('../playwright.config.ts', import.meta.url).href)});
    console.log(JSON.stringify({ workers: c.workers, projects: c.projects.map((p) => p.name) }));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...rest, ...env }, encoding: 'utf8', timeout: 60_000 });
  return JSON.parse(out.trim().split('\n').pop()!) as { workers: unknown; projects: string[] };
}

const names = (list: ReturnType<typeof projects>) => list.map((p) => `${p.name}${p.testMatch ? ` ${String(p.testMatch)}` : ''}`);

describe('WebKit in the visual tests', () => {
  it('runs only for a spec PW_WEBKIT names, given as a name, a file or a path', () => {
    assert.equal(webkitSpec({}), null);
    assert.equal(webkitSpec({ PW_WEBKIT: '' }), null);
    for (const asked of ['status', 'status.spec.ts', 'test/visual/status.spec.ts']) assert.equal(webkitSpec({ PW_WEBKIT: asked }), 'status.spec.ts', asked);
  });

  it('refuses more than one spec, a pattern, or a spec that is not there', () => {
    for (const asked of ['status,failures', 'st*', 'nothing-like-it']) assert.throws(() => webkitSpec({ PW_WEBKIT: asked }), /PW_WEBKIT names one spec file of test\/visual/, asked);
  });

  it('has no WebKit project without one, only that spec with one, and every spec in CI', () => {
    assert.deepEqual(names(projects(null)), ['chromium', 'chromium-performance performance.spec.ts']);
    assert.deepEqual(names(projects('status.spec.ts')), ['chromium', 'webkit status.spec.ts', 'chromium-performance performance.spec.ts']);
    assert.deepEqual(names(projects('performance.spec.ts')), ['chromium', 'chromium-performance performance.spec.ts', 'webkit-performance performance.spec.ts']);
    assert.deepEqual(names(projects('all')), ['chromium', 'webkit', 'chromium-performance performance.spec.ts', 'webkit-performance performance.spec.ts']);
    // The performance projects wait for the engines that run.
    assert.deepEqual(projects(null)[1]!.dependencies, ['chromium']);
    assert.deepEqual(projects('all')[2]!.dependencies, ['chromium', 'webkit']);
  });

  it('runs WebKit with one browser at a time even when PW_WORKERS asks for three, and has no WebKit without PW_WEBKIT', () => {
    const one = configWith({ PW_WEBKIT: 'status', PW_WORKERS: '3' });
    assert.equal(one.workers, 1);
    assert.ok(one.projects.includes('webkit'), one.projects.join(', '));
    const none = configWith({ PW_WORKERS: '3' });
    assert.equal(none.workers, 3);
    assert.deepEqual(none.projects.filter((name) => name.startsWith('webkit')), []);
  });

  it('waits for a calm Mac and lets Tab in WebKit reach every control before a browser starts (globalSetup)', () => {
    assert.deepEqual(config.globalSetup, ['./test/visual/calm.ts', './test/visual/keyboard.ts']);
    // Keyboard navigation on for Playwright's WebKit alone, and what was there before put back after the run.
    const rows: Array<[before: string | null, after: string]> = [
      [null, 'write 2, remove'],
      ['0', 'write 2, write 0'],
      ['2', 'write 2, write 2'],
    ];
    const wrong = rows.flatMap(([before, want]) => {
      const done: string[] = [];
      const restore = tabToEveryControl({ read: () => before, write: (v) => done.push(`write ${v}`), remove: () => done.push('remove') });
      restore();
      return done.join(', ') === want ? [] : [`${before}: ${done.join(', ')}`];
    });
    assert.deepEqual(wrong, []);
  });
});

describe('a visual run on a busy Mac', () => {
  /** A Mac whose load reads `loads` one after the other (the last one stays), on a clock that sleeping moves on. */
  const mac = (loads: number[], waitMs = 60_000) => {
    let t = 0;
    const slept: number[] = [];
    const lines: string[] = [];
    let reads = 0;
    const calm = waitForCalm({
      load: () => loads[Math.min(reads++, loads.length - 1)]!,
      maxLoad: 12,
      waitMs,
      sleep: async (ms) => {
        slept.push(ms);
        t += ms;
      },
      now: () => t,
      log: (line) => void lines.push(line),
    });
    return { calm, slept, lines };
  };

  it('starts at once on a calm Mac', async () => {
    const { calm, slept, lines } = mac([3]);
    await calm;
    assert.deepEqual(slept, []);
    assert.deepEqual(lines, []);
  });

  it('waits, saying so, until the load comes down', async () => {
    const { calm, slept, lines } = mac([40, 40, 40, 30, 8]);
    await calm;
    assert.ok(slept.length >= 1 && slept.every((ms) => ms <= LOOK_EVERY_MS), String(slept));
    assert.match(lines.join('\n'), /load average 40\.0 is above 12; waiting up to 60 s/);
  });

  it('does not start when the load stays high, and says why', async () => {
    const { calm, slept } = mac([45]);
    await assert.rejects(calm, /test:visual did not start: the load average stayed at 45\.0, above 12, for 60 s/);
    assert.equal(slept.reduce((a, b) => a + b, 0), 60_000, 'it waited the whole time first');
  });
});
