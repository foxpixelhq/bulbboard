// The git config keys that make git start a program, switched off for every git command Bulbboard's server runs
// in a repo or a worktree. A worker can write a repo's config (`git config core.fsmonitor …`, a filter driver and a
// .gitattributes line): without this, the server's own background `git status` would start that program for it,
// outside every session, where the person-only check (src/personOnly.ts) sees a sender under no session.
//
// The keys go in through GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> / GIT_CONFIG_VALUE_<n> (git 2.31 and newer), which
// count as `-c` on the command line, above every config file; the arguments stay as they were. Filter
// drivers have names of the repo's choosing, so the ones a repo configures are read first (`git config`, which
// starts nothing) and switched off by name. docs/security-model.md names this boundary.

import type { Runner } from './run.ts';

/** The keys whose value git runs as a program, each with the value that runs nothing (or nothing of the repo's). */
export const GIT_NO_PROGRAMS: Readonly<Record<string, string>> = {
  'core.fsmonitor': 'false',
  'core.hooksPath': '/dev/null',
  // The person's own ssh, not a command of the repo's (an empty value is not "unset" for every key).
  'core.sshCommand': 'ssh',
  'core.gitProxy': '',
  'core.askPass': '',
  'core.editor': 'true',
  'core.pager': 'cat',
  'core.alternateRefsCommand': '',
  'sequence.editor': 'true',
  'diff.guitool': '',
  'diff.tool': '',
  'merge.tool': '',
  'credential.helper': '',
  'gpg.program': '',
  'gpg.ssh.program': '',
  'gpg.x509.program': '',
  'gpg.openpgp.program': '',
  'gpg.ssh.defaultKeyCommand': '',
  'protocol.ext.allow': 'never',
  'uploadpack.packObjectsHook': '',
  'pager.status': 'false',
  'pager.diff': 'false',
  'pager.log': 'false',
};

/**
 * The driver keys a repo can name that a read runs: a filter's clean, smudge and process, set empty (no filter; git
 * checked: status and archive then read the bytes as they are). `diff.external` and a diff driver's textconv and
 * command run only for a patch: every patch the server makes passes `--no-ext-diff --no-textconv` (an empty
 * `diff.external` is not "unset": git tries to run it). Merge drivers run only in a merge, which the server does not make.
 */
const DRIVER_KEYS = /^filter\.[^\n]+\.(?:clean|smudge|process)$/i;

/**
 * The scopes `git config --show-scope` names whose credential helpers a fetch keeps: the person's own and git's built-in
 * file ("unknown": Apple Git's /Applications/Xcode.app/…/git-core/gitconfig). Not "local" or "worktree" (the repo's, which a
 * worker can write) and not "command" (the empty value above, and any `-c`).
 */
const KEPT_HELPER_SCOPES: ReadonlySet<string> = new Set(['system', 'global', 'unknown']);

/** `keys` (and then `more`, a key may come again) as GIT_CONFIG_COUNT and its pairs, for a child's environment. */
export function gitConfigEnv(keys: Readonly<Record<string, string>>, more: ReadonlyArray<readonly [string, string]> = []): Record<string, string> {
  const env: Record<string, string> = {};
  const entries = [...Object.entries(keys), ...more];
  entries.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  env.GIT_CONFIG_COUNT = String(entries.length);
  return env;
}

/** A credential helper key: the plain one, or one for a URL (`credential.https://github.com.helper`, what `gh auth setup-git` writes). */
const HELPER_KEY = /^credential\.(?:.+\.)?helper$/i;

/**
 * The credential helpers a fetch may use, as the pairs to put after the empty `credential.helper` that drops the
 * repo's: those of the person's own config (system, global) and of git's built-in file, the plain key and the URL ones
 * alike, in git's order. An empty value is kept too: it is the person's reset of the list (git-config(1)). Apple Git
 * keeps its osxkeychain in a file that neither `--system` nor `--global` reads, so the scope comes from `--show-scope`.
 * A helper of the repo (local, worktree) or of the command line is a program someone else chose and is never kept.
 *
 * The read is made in `/`, outside any repo, so no repo's own config is read at all, and with `-z` (each entry is
 * `scope NUL key NL value NUL`), so a value with a newline in it cannot pass for another scope's line. The scope
 * filter stays as the second wall. Needs git 2.31 (the same as the keys above); an older git reads nothing and keeps no helper.
 */
async function keptCredentialHelpers(run: Runner, timeoutMs: number): Promise<Array<[string, string]>> {
  const got = await run('git', ['config', '-z', '--show-scope', '--get-regexp', '^credential\\..*helper$'], { cwd: '/', timeoutMs, env: { ...GIT_NO_PROGRAMS_ENV } }).catch(() => null);
  const helpers: Array<[string, string]> = [];
  if (got?.code !== 0) return helpers;
  const parts = got.stdout.split('\0');
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const entry = parts[i + 1]!;
    const nl = entry.indexOf('\n');
    const key = nl < 0 ? entry : entry.slice(0, nl);
    const value = nl < 0 ? '' : entry.slice(nl + 1);
    if (KEPT_HELPER_SCOPES.has(parts[i]!) && HELPER_KEY.test(key)) helpers.push([key, value]);
  }
  return helpers;
}

/**
 * git never prompts for credentials: a fetch without access fails instead of waiting for an answer. git does not
 * prompt in a terminal for a user name or password, and Git Credential Manager does not open its window. An ssh key
 * with a passphrase and no agent can still fail only at the timeout. The update fetch (src/updates.ts) and sync-main's
 * fetch (src/syncMain.ts) run with it.
 */
export const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

/**
 * Transports without authentication (git://, http://, ftp://), or null: anyone on the network path could hand over
 * another branch or other tags. The update fetch and sync-main's fetch refuse them.
 */
export function insecureTransport(url: string): string | null {
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(url)?.[1]?.toLowerCase();
  return scheme === 'git' || scheme === 'http' || scheme === 'ftp' ? scheme : null;
}

/** The environment that switches off the fixed keys only: for git commands that read no file through a driver (`config --get`, `rev-parse`). */
export const GIT_NO_PROGRAMS_ENV: Readonly<Record<string, string>> = gitConfigEnv(GIT_NO_PROGRAMS);

/**
 * The environment for git commands in `dir` that may read files (status, diff, archive, checkout): the fixed keys,
 * and every filter driver the repo's config names, switched off by name (its `required`
 * too). When the config cannot be read, the fixed keys alone.
 */
export async function safeGitEnv(run: Runner, dir: string, timeoutMs: number, { credentials = false } = {}): Promise<Record<string, string>> {
  const read = await run('git', ['-C', dir, 'config', '--name-only', '--get-regexp', '^filter\\.'], { timeoutMs, env: { ...GIT_NO_PROGRAMS_ENV } }).catch(() => null);
  const helpers = credentials ? await keptCredentialHelpers(run, timeoutMs) : [];
  const keys: Record<string, string> = { ...GIT_NO_PROGRAMS };
  for (const key of read?.code === 0 ? read.stdout.split('\n').map((l) => l.trim()) : []) {
    if (!DRIVER_KEYS.test(key)) continue;
    keys[key] = '';
    const filter = /^(filter\..+)\.(?:clean|smudge|process)$/i.exec(key)?.[1];
    if (filter) keys[`${filter}.required`] = 'false';
  }
  return gitConfigEnv(keys, helpers);
}
