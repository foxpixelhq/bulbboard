// Preloaded with --import into a Bulbboard the tests start (src/main.ts): lsof as on a Mac under heavy
// load (a load average of 44 to 80), where one took seconds. Swaps the Runner that src/run.ts exports for
// one that answers each lsof $BULBBOARD_TEST_LSOF_LATE_MS ms late, or not before the caller's timeout,
// as the real run does when it kills a command that ran too long. Every other command runs as it is.
import { registerHooks } from 'node:module';

const slow = (real) => `
import { run as realRun } from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
const late = Number(process.env.BULBBOARD_TEST_LSOF_LATE_MS ?? 0);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const run = async (command, args, options) => {
  if (!command.endsWith('/lsof') && command !== 'lsof') return realRun(command, args, options);
  if (late >= options.timeoutMs) {
    await wait(options.timeoutMs);
    return { code: null, stdout: '', stderr: '', timedOut: true, spawnError: null, durationMs: options.timeoutMs };
  }
  await wait(late);
  return realRun(command, args, { ...options, timeoutMs: options.timeoutMs - late });
};
`;

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/src/run.ts')) return nextLoad(url, context);
    return { format: 'module', shortCircuit: true, source: slow(`${url}?real`) };
  },
});
