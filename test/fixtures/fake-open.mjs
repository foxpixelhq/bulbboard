// Preloaded with --import into a Bulbboard the tests start (src/main.ts). It swaps the Runner that
// src/run.ts exports for one that writes each command, as a JSON line, to $BULBBOARD_TEST_COMMANDS.
// osascript and open are only written down: osascript names a made-up browser, and nothing opens.
// Every other command runs for real.
import { registerHooks } from 'node:module';

const fake = (real) => `
import { appendFileSync } from 'node:fs';
import { run as realRun } from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
const FAKED = new Set(['/usr/bin/osascript', '/usr/bin/open']);
export const run = (command, args, options) => {
  appendFileSync(process.env.BULBBOARD_TEST_COMMANDS, JSON.stringify({ command, args }) + '\\n');
  if (!FAKED.has(command)) return realRun(command, args, options);
  const stdout = command === '/usr/bin/osascript' ? '/Applications/Fake Browser.app\\n' : '';
  return Promise.resolve({ code: 0, stdout, stderr: '', timedOut: false, spawnError: null, durationMs: 1 });
};
`;

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/src/run.ts')) return nextLoad(url, context);
    return { format: 'module', shortCircuit: true, source: fake(`${url}?real`) };
  },
});
