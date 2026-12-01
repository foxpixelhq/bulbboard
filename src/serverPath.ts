// The PATH Bulbboard's server runs with when no terminal starts it (the LaunchAgent, the systemd unit, the
// Mac app), and the check that claude is found on it. A login shell that is not interactive reads
// .zprofile but never .zshrc, and the official Claude Code installer puts ~/.local/bin on PATH in .zshrc
// only: without this, `claude` works in a terminal and the server cannot find it. Setup records the PATH
// of the terminal it ran in (src/install.ts: the login item and runtime.json), and every server start
// that has no terminal sets it.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';
import type { Runner } from './run.ts';
import { shellInner } from './shellQuote.ts';

/** The PATH runtime.json (src/install.ts, the runtime step) records for the server, or null without one. */
export async function recordedPath(runtimeFile: string): Promise<string | null> {
  try {
    const saved: unknown = JSON.parse(await readFile(runtimeFile, 'utf8'));
    return isRecord(saved) && typeof saved.path === 'string' && saved.path !== '' ? saved.path : null;
  } catch {
    return null;
  }
}


/**
 * The PATH the server needs: the folder of claude, the folder of node, then the absolute entries of the
 * user's PATH in their order, each once. A relative entry (`.`, an empty one) means another folder in
 * the server than in the terminal, so it is left out. `claude` and `node` are absolute paths or null.
 */
export function serverPath(userPath: string | undefined, programs: { claude: string | null; node: string | null }): string {
  const dirs = [programs.claude, programs.node].filter((p): p is string => p !== null && path.isAbsolute(p)).map((p) => path.dirname(p));
  const entries = [...dirs, ...(userPath ?? '').split(path.delimiter).filter((dir) => dir !== '' && path.isAbsolute(dir))];
  return [...new Set(entries)].join(path.delimiter);
}

/**
 * What a command without a terminal starts with, so the PATH is exactly the recorded one: a login shell
 * reads /etc/zprofile, whose path_helper puts the system folders first, and ~/.zprofile, which may set
 * PATH again. Empty when nothing was recorded (a setup from before the PATH was).
 */
export const pathExport = (recorded: string | null | undefined): string => (recorded ? `PATH='${shellInner(recorded)}'; export PATH; ` : '');

/** The login shell the LaunchAgent and the Mac app run their command in (src/platform/darwin.ts). */
export const LOGIN_SHELL = '/bin/zsh';

/** Login shells that take the POSIX command loginCommand writes; any other (fish) gets /bin/sh. */
const POSIX_SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);

/**
 * The shell a login item runs its command in: zsh for the LaunchAgent, the person's own POSIX shell for the
 * systemd unit (src/platform/linux.ts). The check for claude runs in the same one.
 */
export function loginShellFor(os: NodeJS.Platform, env: NodeJS.ProcessEnv): string {
  if (os === 'darwin') return LOGIN_SHELL;
  return env.SHELL && path.isAbsolute(env.SHELL) && POSIX_SHELLS.has(path.basename(env.SHELL)) ? env.SHELL : '/bin/sh';
}

/** How long the check may take: a login shell reads the person's .zprofile, which may be slow. */
export const CLAUDE_CHECK_MS = 20_000;

/** Why claude cannot be found on `recorded`, with the fix: one message for setup, selftest and the terminals. */
export function claudeMissing(recorded: string): string {
  return (
    `claude is not on the PATH of Bulbboard's server (${recorded}), so no session, terminal or sign-in can start. ` +
    'Fix: open a terminal where "command -v claude" prints its path and run bulbboard setup there (in a clone: npm run setup); ' +
    'it records that terminal\'s PATH for the server. If claude is an alias or a shell function, add the folder of the claude program to PATH in ~/.zprofile first.'
  );
}

/**
 * Looks for claude the way the login item will: a login shell with nothing of this process's environment
 * but HOME and the recorded PATH (launchd passes the same), which then sets that PATH as the login
 * command does. The absolute path of claude, or why it was not found with the fix.
 */
export async function claudeForServer(
  run: Runner,
  home: string,
  recorded: string,
  shell: string = LOGIN_SHELL,
): Promise<{ ok: true; claude: string } | { ok: false; problem: string }> {
  const result = await run('/usr/bin/env', ['-i', `HOME=${home}`, `PATH=${recorded}`, shell, '-lc', `${pathExport(recorded)}command -v claude`], {
    cwd: home,
    timeoutMs: CLAUDE_CHECK_MS,
  });
  const found = result.stdout.trim().split('\n').at(-1) ?? '';
  if (result.code === 0 && path.isAbsolute(found)) return { ok: true, claude: found };
  if (result.timedOut) return { ok: false, problem: `A login shell (${shell} -l) did not finish within ${CLAUDE_CHECK_MS / 1000} s, so it is not known whether Bulbboard's server finds claude. Look at ~/.zprofile for a command that waits, then run bulbboard setup again.` };
  return { ok: false, problem: claudeMissing(recorded) };
}
