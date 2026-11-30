// Preloaded with --import into every Bulbboard test/helpers.ts startBulbboard starts (src/main.ts). The tests are
// often run by a worker, so the test runner itself runs under a Claude Code process: the person-only check's look
// at the names of the sender's parents (lookUpTrees, byName, src/platform/peerProcess.ts) would take every test
// that acts as the page for a session. This swaps lookUpTrees for one that looks at the listed sessions only, so a
// test asserts the same thing wherever it runs, and that answers "outside" at once when no session is listed, as the
// server did before the look by name, so a test that does not test the check does not wait for ps and lsof on a busy
// Mac. The look by name has its own tests (test/peer-process.test.ts, test/session-proof.test.ts); the real look
// under listed sessions runs in test/session-proof-server.test.ts.
import { registerHooks } from 'node:module';

const fake = (real) => `
import { lookUpTrees as realLookUpTrees } from ${JSON.stringify(real)};
export * from ${JSON.stringify(real)};
export async function lookUpTrees(requests, deps, deadline) {
  const listed = requests.map((r, i) => [r, i]).filter(([r]) => r.sessions.length > 0);
  const found = await realLookUpTrees(listed.map(([r]) => ({ ...r, byName: false })), deps, deadline);
  const answers = requests.map(() => ({ sender: null, under: null }));
  listed.forEach(([, i], k) => (answers[i] = found[k]));
  return answers;
}
`;

registerHooks({
  load(url, context, nextLoad) {
    if (!/\/(src|lib)\/platform\/peerProcess\.(ts|js)$/.test(url)) return nextLoad(url, context);
    return { format: 'module', shortCircuit: true, source: fake(`${url}?real`) };
  },
});
