import path from 'node:path';
import { pathExport } from '../serverPath.ts';
import type { LoginTarget } from './types.ts';

/** `p` as it sits inside single quotes in a shell command. */
export const shellInner = (p: string) => p.replaceAll("'", "'\\''");

/**
 * The shell command a login item runs: the node and `<root>/bin/bulbboard.mjs` that setup saved, both by
 * absolute path (target.projectRoot and target.node are the stable ones, src/installKind.ts: opt, not
 * Cellar). A login shell that is not interactive never reads .zshrc (or .bashrc), where nvm and fnm put
 * node on PATH and the official Claude Code installer puts ~/.local/bin, so it does not find claude the
 * way a terminal does: node is never looked up, and the command sets the PATH setup recorded
 * (target.path, src/serverPath.ts) before anything else, so claude is found as in the terminal setup ran in.
 *
 * Both files are checked first. When either is gone (brew uninstall without `setup --remove`, a clone that
 * moved, an nvm node that was removed) the command says so in the log and exits 0: KeepAlive
 * {SuccessfulExit=false} and systemd's Restart=on-failure leave an exit 0 alone, where the 78 it was before
 * (and a failing cd) made launchd start it again and again. The next login looks again.
 */
export function loginCommand(target: Pick<LoginTarget, 'projectRoot' | 'node' | 'path'>): string {
  const node = shellInner(target.node);
  const script = shellInner(path.join(target.projectRoot, 'bin', 'bulbboard.mjs'));
  const gone =
    `Bulbboard did not start: ${target.node} or ${path.join(target.projectRoot, 'bin', 'bulbboard.mjs')} was not found ` +
    `(uninstalled or moved, or node changed). Nothing restarts it. Run setup again: bulbboard setup (in a clone: npm run setup)`;
  return `${pathExport(target.path)}[ -x '${node}' ] && [ -f '${script}' ] || { printf '%s\\n' '${shellInner(gone)}' >&2; exit 0; }; exec '${node}' '${script}' serve`;
}
