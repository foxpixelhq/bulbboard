// The old way in: `node scripts/setup.ts` is `bulbboard setup` (src/setupCli.ts; npm run setup runs bin).
import path from 'node:path';
import { runSetup } from '../src/setupCli.ts';

process.exitCode = await runSetup(process.argv.slice(2), path.resolve(import.meta.dirname, '..'));
