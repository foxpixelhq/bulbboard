import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { installInfo } from './installKind.ts';
import { modulesDirOf } from './modulesDir.ts';
import { appPaths } from './paths.ts';
import { checkPty } from './ptyCheck.ts';
import { spawnPty } from './pty.ts';
import { type Runner, run } from './run.ts';
import { claudeForServer, loginShellFor, recordedPath } from './serverPath.ts';
import { inRange, nodeRange } from './updates.ts';

export interface SelftestResult {
  ok: boolean;
  /** What was checked and found fine, one line each. */
  passed: string[];
  /** What is missing or broken, each with its fix where there is one. */
  problems: string[];
}

/** Starts /bin/echo in a terminal of node-pty; null when it ran and ended with 0, else why not. */
function echoInPty(root: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const term = spawnPty('/bin/echo', ['selftest'], { cwd: root, cols: 80, rows: 24 });
      const timer = setTimeout(() => {
        term.kill();
        resolve('a terminal started /bin/echo and it did not end within 5 s');
      }, 5000);
      term.onExit(({ exitCode }) => {
        clearTimeout(timer);
        resolve(exitCode === 0 ? null : `a terminal ran /bin/echo and it ended with ${exitCode}`);
      });
    } catch (err) {
      resolve(err instanceof Error ? err.message : String(err));
    }
  });
}

/**
 * What an install needs to work, checked without a server: Node against engines, bin/bulbboard.mjs, the
 * files of the page (public/index.html and xterm), and the terminals (node-pty loads, its spawn-helper is
 * executable, and a terminal runs /bin/echo), and once setup recorded the server's PATH, that claude is
 * found on it the way the login item looks (src/serverPath.ts). Used by `bulbboard selftest`, brew's `test do`, the npm smoke
 * test and the release gate.
 */
export async function selftest(
  root: string,
  deps: { echo?: (root: string) => Promise<string | null>; env?: NodeJS.ProcessEnv; home?: string; run?: Runner; os?: NodeJS.Platform } = {},
): Promise<SelftestResult> {
  const passed: string[] = [];
  const problems: string[] = [];
  const check = (ok: boolean, good: string, bad: string) => (ok ? passed.push(good) : problems.push(bad));

  let range: string | null = null;
  try {
    range = nodeRange(readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    // No package.json to read: no range to check against.
  }
  check(range === null || inRange(process.versions.node, range) !== false, `Node ${process.versions.node}`, `Node ${process.versions.node} is outside engines (${range}) of package.json`);

  const info = installInfo({ root });
  passed.push(`install: ${info.kind}, ${info.root}`);
  const script = path.join(root, 'bin', 'bulbboard.mjs');
  check(existsSync(script), 'bin/bulbboard.mjs', `bin/bulbboard.mjs is missing (${script})`);

  const index = path.join(root, 'public', 'index.html');
  check(existsSync(index), 'public/index.html', `public/index.html is missing (${index})`);
  const xterm = modulesDirOf('@xterm/xterm', import.meta.url);
  check(xterm !== null && existsSync(path.join(xterm, '@xterm', 'xterm', 'lib', 'xterm.mjs')), '@xterm/xterm', '@xterm/xterm is not installed (run npm install in the folder of Bulbboard)');

  const pty = checkPty();
  for (const file of pty.changed) passed.push(`made ${file} executable`);
  if (pty.problem) problems.push(pty.problem);
  else {
    const failed = await (deps.echo ?? echoInPty)(root);
    check(failed === null, 'node-pty runs a terminal', `terminals do not work: ${failed}`);
  }

  // Setup's own check (src/setupCli.ts): claude on the PATH it recorded, as the login item will look for it.
  const recorded = await recordedPath(appPaths(deps.env ?? process.env).runtime);
  if (recorded === null) passed.push('claude for the server: not checked, setup has not recorded its PATH here yet');
  else {
    const found = await claudeForServer(deps.run ?? run, deps.home ?? homedir(), recorded, loginShellFor(deps.os ?? process.platform, deps.env ?? process.env));
    if (found.ok) passed.push(`claude for the server: ${found.claude}`);
    else problems.push(found.problem);
  }
  return { ok: problems.length === 0, passed, problems };
}
