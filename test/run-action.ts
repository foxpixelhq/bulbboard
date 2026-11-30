// Loaded with --import before src/main.ts: swaps src/server.ts for a stand-in whose createServer runs
// one action of the real action table, as the page would (BULBBOARD_TEST_ACTION names it, and
// BULBBOARD_TEST_BODY holds its JSON body), prints the answer and exits. src/run.ts is wrapped too:
// /usr/bin/open is only recorded and printed, never run, so nothing opens on the Mac the test runs on.
import { registerHooks } from 'node:module';

const SERVER = new URL('../src/server.ts', import.meta.url).href;
const RUN = new URL('../src/run.ts', import.meta.url).href;
/** The real src/run.ts under another URL, so the wrapper can load it without loading itself. */
const REAL_RUN = `${RUN}?real`;

const SERVER_STAND_IN = `data:text/javascript,${encodeURIComponent(`
export function createServer(options) {
  const name = process.env.BULBBOARD_TEST_ACTION;
  const body = JSON.parse(process.env.BULBBOARD_TEST_BODY || '{}');
  globalThis.bulbboardOpened = [];
  Promise.resolve(options.actions[name].run(body, { fromPage: true, sessionId: null })).then(
    (response) => process.stdout.write(JSON.stringify({ response, opened: globalThis.bulbboardOpened }), () => process.exit(0)),
    (err) => process.stdout.write(JSON.stringify({ thrown: String(err) }), () => process.exit(1)),
  );
  return { on() {}, listen() {} };
}
export async function staticFiles() {
  return [];
}
`)}`;

const RUN_STAND_IN = `data:text/javascript,${encodeURIComponent(`
export * from ${JSON.stringify(REAL_RUN)};
import { run as realRun } from ${JSON.stringify(REAL_RUN)};
export function run(command, args, options) {
  if (command !== '/usr/bin/open') return realRun(command, args, options);
  (globalThis.bulbboardOpened ??= []).push(args);
  return Promise.resolve({ code: 0, stdout: '', stderr: '', timedOut: false, spawnError: null, durationMs: 0, truncated: false });
}
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    if (resolved.url === SERVER) return { url: SERVER_STAND_IN, shortCircuit: true };
    if (resolved.url === RUN) return { url: RUN_STAND_IN, shortCircuit: true };
    return resolved;
  },
});
