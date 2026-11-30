// The environment a test run gets, whether it is npm test (scripts/test.ts) or a run in a mutation clone
// (scripts/mutation-check.ts): its config folder is a scratch folder, never the real ~/.config/bulbboard.
// A mutation may break the very code that honours BULBBOARD_HOME (src/brand.ts, src/paths.ts), and the
// folder it falls back to is under HOME; so every run gets a scratch HOME too. Before this a mutation run
// rewrote the real runtime.json (setup's Runtime step) and named a deleted clone as the root.
// The browsers of the page tests (Playwright's, test/e2e) get the scratch HOME as well; they are found in the
// account's own cache all the same (scripts/e2e-run.ts browsersPath).
// The scratch HOME exists from the start (makeScratch): under a HOME that does not, Playwright's WebKit on macOS
// lost its GPU process at every start (WebKit's 3 s watchdog), and after the third the page's own process, so
// a click waited for good and the page stopped asking the server (test/e2e/INVENTORY.md).
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Set in every environment this file builds; test/config-isolation.test.ts checks what it promises. */
export const ISOLATED_FLAG = 'BULBBOARD_TEST_ISOLATED';

/**
 * `base` with the config folder under `scratch` (BULBBOARD_HOME replaced), and HOME and USERPROFILE too.
 */
export function isolatedEnv(base: NodeJS.ProcessEnv, scratch: string): NodeJS.ProcessEnv {
  const home = homeIn(scratch);
  const config = { BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), [ISOLATED_FLAG]: '1' };
  // git reads the person's name and email from ~/.gitconfig: still read, from where it is, never written.
  const gitconfig = base.GIT_CONFIG_GLOBAL || (base.HOME && existsSync(path.join(base.HOME, '.gitconfig')) ? path.join(base.HOME, '.gitconfig') : undefined);
  return { ...base, ...(gitconfig ? { GIT_CONFIG_GLOBAL: gitconfig } : {}), ...config, HOME: home, USERPROFILE: home };
}

/** The scratch HOME of `scratch`, as isolatedEnv names it. */
const homeIn = (scratch: string): string => path.join(scratch, 'home');

/** A new scratch folder for one run, under `parent` (the temp folder), named `<prefix>XXXXXX`, with its HOME made already. */
export function makeScratch(prefix: string, parent = tmpdir()): string {
  const scratch = mkdtempSync(path.join(parent, prefix));
  mkdirSync(homeIn(scratch));
  return scratch;
}
