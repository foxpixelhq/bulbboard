// Before npm run test:visual starts a browser: a Mac busy with something else (a game, other sessions'
// tests, fileproviderd) made the suite fail without any change in the page: an axe check that found
// nothing and screenshots that ran past their 10 s (load average 36-50; the same run passed at 5-8). So the
// run waits for the load average to come down, as test/visual/measure-status-cpu.ts does, and does not
// start at all while it stays high. Outside CI only: CI's runner is its own machine.
//
//   PW_MAX_LOAD=20 npm run test:visual   the highest 1-minute load average it starts at (the Mac's cores by default)
//   PW_LOAD_WAIT=0 npm run test:visual   how many seconds it waits for that (300 by default)
import os from 'node:os';

export interface Calm {
  /** The 1-minute load average now. */
  load: () => number;
  maxLoad: number;
  waitMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
  log: (line: string) => void;
}

/** How often it looks again while the Mac is busy. */
export const LOOK_EVERY_MS = 10_000;

/** Waits until the load is at most `maxLoad`, for up to `waitMs`; throws, saying so, when it stays higher. */
export async function waitForCalm({ load, maxLoad, waitMs, sleep, now, log }: Calm): Promise<void> {
  const start = now();
  if (load() <= maxLoad) return;
  log(`test:visual: load average ${load().toFixed(1)} is above ${maxLoad}; waiting up to ${Math.round(waitMs / 1000)} s for the Mac to calm down.`);
  while (load() > maxLoad) {
    if (now() - start >= waitMs) {
      throw new Error(
        `test:visual did not start: the load average stayed at ${load().toFixed(1)}, above ${maxLoad}, for ${Math.round(waitMs / 1000)} s. ` +
          'Under that load screenshots and checks fail without a change in the page. Run it when the Mac is quieter (PW_WORKERS=1 nice -n 10), or set PW_MAX_LOAD.',
      );
    }
    await sleep(Math.min(LOOK_EVERY_MS, waitMs - (now() - start)));
  }
}

/** Playwright's globalSetup (playwright.config.ts). */
export default async function globalSetup(): Promise<void> {
  if (process.env.CI) return;
  await waitForCalm({
    load: () => os.loadavg()[0]!,
    maxLoad: Number(process.env.PW_MAX_LOAD) || os.availableParallelism(),
    waitMs: (process.env.PW_LOAD_WAIT === undefined ? 300 : Number(process.env.PW_LOAD_WAIT)) * 1000,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    log: (line) => console.log(line),
  });
}
