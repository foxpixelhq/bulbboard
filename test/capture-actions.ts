// Loaded with --import before src/main.ts: swaps src/server.ts for a stand-in whose createServer prints
// every action's pageOnly (null for the ones sessions may take) and exits. A test reads the real action
// table that way, without a port, a poller or a session.
import { registerHooks } from 'node:module';

const SERVER = new URL('../src/server.ts', import.meta.url).href;
const STAND_IN = `data:text/javascript,${encodeURIComponent(`
export function createServer(options) {
  const table = Object.fromEntries(Object.entries(options.actions).map(([name, action]) => [name, action.pageOnly ?? null]));
  process.stdout.write(JSON.stringify(table), () => process.exit(0));
  return { on() {}, listen() {} };
}
export async function staticFiles() {
  return [];
}
`)}`;

registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    return resolved.url === SERVER ? { url: STAND_IN, shortCircuit: true } : resolved;
  },
});
