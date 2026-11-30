// Loaded with --import into a server under test: node-pty fails to load, as a native build does where
// there is no compiler or the install scripts were blocked.
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node-pty') throw new Error('fake: pty.node was not built for this machine');
    return nextResolve(specifier, context);
  },
});
