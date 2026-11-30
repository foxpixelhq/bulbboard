// The live check of the law-research sandbox, in a clone: the same as `bulbboard law-check`
// (src/lawProof.ts says what it does and proves). Run it after each Claude Code update; a law-research
// round runs only on a Claude Code version it passed on. It starts one real research session with your
// own login and uses a little plan usage.
//
//   node scripts/check-law-research.ts [--keep]
//
// Exit code: 0 passed (and recorded in the data folder), 1 a guard did not hold, 3 inconclusive: the
// session never tried something, so it is not proved.
import { lawCheckCommand } from '../src/lawProof.ts';
import { appPaths } from '../src/paths.ts';
import { run } from '../src/run.ts';

process.exitCode = await lawCheckCommand(process.argv.slice(2), appPaths().lawProof, run);
