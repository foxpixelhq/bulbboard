// `bulbboard sync-main`: a worker brings the default branch into its own branch without a permission
// prompt. A worker's --settings allow this one exact command (SYNC_MAIN_RULE in src/workerSettings.ts),
// while `git merge` keeps asking (OUTWARD), so everything else is checked here, each time it runs:
// - the Settings switch (syncMain), read now, so running and resumed workers follow a change at once;
// - the session is a worker Bulbboard started (worker-kinds.json), never a read-only one or another session;
// - the shell's folder is that session's own linked worktree, HEAD a branch of its own (not the default
//   branch, main or master), the tree clean, and the default branch known: what origin/HEAD names, else
//   the one local branch of main and master (with both or neither it refuses).
// It runs the repo's git hooks as any merge does: a commit, which a worker makes without a prompt, runs them too.
// It takes no argument: the worker is the session it runs in. It fetches the default branch from origin and
// merges it as origin has it now (finished work is merged there, so the local one is often behind); without an
// origin, the local default branch. Only that branch is fetched, and nothing is pushed. No server needed.
import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { ENV_PREFIX, chooseAppDir } from './brand.ts';
import { compareVersions } from './claudeVersion.ts';
import { GIT_ENV, GIT_NO_PROGRAMS_ENV, insecureTransport, safeGitEnv } from './gitSafe.ts';
import { parseParents } from './heavyRun.ts';
import { appPathsIn } from './paths.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import { type Runner, run as realRun } from './run.ts';
import { SettingsStore } from './settings.ts';
import { type WorkerKind, WorkerKinds } from './workerKinds.ts';

/** What decide() needs to know, gathered by syncFacts(). */
export interface SyncFacts {
  /** The variables set in the caller's environment that name other data or Claude folders, or another git repo (redirectedBy). */
  redirected: string[];
  /** The Settings switch, read when the command runs. */
  on: boolean;
  /** Why the session could not be told (no CLAUDE_PID, its session file missing, of another session…); null when it could. */
  sessionProblem: string | null;
  /** How Bulbboard started this session (worker-kinds.json); null when it did not, or the session is unknown. */
  kind: WorkerKind | null;
  /** The real path of the top of the session's own working folder (its cwd in Claude Code); null when unknown. */
  sessionTop: string | null;
  /** The real path of the top of the worktree the command runs in. */
  top: string | null;
  /** Whether that worktree is a linked one (`git worktree add`): its git folder is not the repo's common one. */
  linked: boolean;
  /** The branch HEAD is a symbolic ref to; null for a detached HEAD. */
  branch: string | null;
  /** The default branch, from refs/remotes/origin/HEAD; null when there is no origin/HEAD. */
  defaultBranch: string | null;
  /** Which of main and master are local branches: the default when origin/HEAD is missing and only one is. */
  localMains: string[];
  /** Tracked files changed, staged or not; untracked ones do not count (a node_modules link, say). */
  dirty: boolean;
  /** A git command that failed, with what it said; null when every one worked. */
  gitError: string | null;
}

export type SyncDecision = { ok: true; base: string; branch: string } | { ok: false; why: string };

/** The exit codes: merged (or up to date), stopped (a conflict or a failed merge), refused (or used wrongly). */
export const SYNC_EXIT = { merged: 0, stopped: 1, refused: 2 } as const;

export const SYNC_USAGE = 'Usage: bulbboard sync-main (no arguments; run it in your own worktree)';

/** The words of a refusal: sync-main's, or another command of a worker's own branch that shares its checks (src/pushBranch.ts). */
export interface DecideWords {
  /** How every refusal starts. */
  nothing: string;
  /** What the command runs on, after "reads its switch and your session only from …". */
  runs: string;
  /** The switch is off, with where it is. */
  off: string;
  /** What to do instead, to whom (the operator's name). */
  ask: (operator: string) => string;
  /** What a read-only task may not do. */
  readOnly: string;
}

export const SYNC_WORDS: DecideWords = {
  nothing: 'sync-main: nothing was merged',
  runs: "sync-main reads its switch and your session only from Bulbboard's default data folder and ~/.claude, and runs git only on the folder's own repo",
  off: 'merging main without asking is off (Settings, Sessions Bulbboard starts)',
  ask: (operator) => `Ask ${operator} before you merge the default branch into your branch; git merge asks for permission.`,
  readOnly: 'a read-only task may not merge',
};

/**
 * Whether a merge of the default branch into this worktree's branch may go ahead without asking. Passes
 * only when the switch is on, the session is a worker, and the folder is that worker's linked worktree with
 * HEAD a symbolic ref to its own branch, a known default branch other than it, and a clean tree. push-branch
 * asks the same of its own facts, in its own words.
 */
export function decide(f: SyncFacts, operator: string, words: DecideWords = SYNC_WORDS): SyncDecision {
  const refuse = (why: string): SyncDecision => ({ ok: false, why: `${words.nothing}: ${why}` });
  const ask = words.ask(operator);
  if (f.redirected.length > 0) {
    const set = `${f.redirected.join(', ')} ${f.redirected.length === 1 ? 'is' : 'are'} set`;
    return refuse(`${set}, and ${words.runs}. ${ask}`);
  }
  if (!f.on) return refuse(`${words.off}. ${ask}`);
  if (f.sessionProblem !== null) return refuse(`Bulbboard cannot tell which session runs it: ${f.sessionProblem}.`);
  if (f.kind !== 'worker') return refuse(`this session is not a worker Bulbboard started (${words.readOnly}).`);
  if (f.gitError !== null) return refuse(`git failed: ${f.gitError}`);
  if (f.top === null || !f.linked) return refuse('this folder is not a linked worktree; run it in your own worktree.');
  if (f.sessionTop === null) return refuse("Bulbboard cannot tell this session's working folder.");
  if (f.top !== f.sessionTop) return refuse(`this folder is not your worktree (${f.sessionTop}).`);
  if (f.branch === null) return refuse('HEAD is detached; check out your branch first.');
  // Without origin/HEAD, the one local branch of main and master is the default; with both or neither it is unknown.
  const setHead = 'so the default branch is unknown (git remote set-head origin --auto sets it).';
  if (f.defaultBranch === null && f.localMains.length === 0) return refuse(`origin/HEAD is missing and there is no local main or master, ${setHead}`);
  if (f.defaultBranch === null && f.localMains.length > 1) return refuse(`origin/HEAD is missing and both main and master exist, ${setHead}`);
  const base = f.defaultBranch ?? f.localMains[0]!;
  if (f.branch === base || f.branch === 'main' || f.branch === 'master') return refuse(`HEAD is ${f.branch}, not a branch of your own.`);
  if (f.dirty) return refuse('the worktree has uncommitted changes; commit them first.');
  return { ok: true, base, branch: f.branch };
}

/** How long one git command that reads may take. */
const GIT_TIMEOUT_MS = 120_000;
/** How long the merge may take: long, as it runs the repo's hooks, and a merge stopped halfway needs checking. */
const MERGE_TIMEOUT_MS = 30 * 60_000;
/** The most of git's own words a line repeats. */
const MAX_SAID = 400;

const said = (r: { stdout: string; stderr: string; spawnError: string | null; timedOut: boolean }) =>
  (r.spawnError ?? (r.timedOut ? 'timed out' : `${r.stderr.trim() || r.stdout.trim()}`)).replace(/\s+/g, ' ').slice(0, MAX_SAID) || 'no output';

/** The real path of `p`, or `p` when it cannot be resolved. */
const real = (p: string) => realpath(p).catch(() => p);

/** The git facts of the folder `cwd`: worktree, branch, default branch, clean tree. */
export async function gitFacts(cwd: string, run: Runner = realRun): Promise<Pick<SyncFacts, 'top' | 'linked' | 'branch' | 'defaultBranch' | 'localMains' | 'dirty' | 'gitError'>> {
  const git = (args: string[]) => run('git', args, { cwd, timeoutMs: GIT_TIMEOUT_MS });
  const failed = (what: string, r: Parameters<typeof said>[0]) => ({ top: null, linked: false, branch: null, defaultBranch: null, localMains: [], dirty: false, gitError: `${what}: ${said(r)}` });

  const where = await git(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
  const [top, gitDir, commonDir] = where.stdout.split('\n');
  if (where.code !== 0 || !top || !gitDir || !commonDir) return failed('git rev-parse', where);
  // symbolic-ref --quiet exits 1, silently, for a detached HEAD or a ref that is not there.
  const head = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (head.code !== 0 && head.code !== 1) return failed('git symbolic-ref HEAD', head);
  // The full name: --short gives remotes/origin/main when a local branch is named origin/main.
  const origin = await git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  if (origin.code !== 0 && origin.code !== 1) return failed('git symbolic-ref origin/HEAD', origin);
  const mains = await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/main', 'refs/heads/master']);
  if (mains.code !== 0) return failed('git for-each-ref', mains);
  const status = await git(['status', '--porcelain', '--untracked-files=no']);
  if (status.code !== 0) return failed('git status', status);

  const named = origin.code === 0 ? /^refs\/remotes\/origin\/(.+)$/.exec(origin.stdout.trim()) : null;
  const defaultName = named?.[1] ?? '';
  return {
    top: await real(top),
    linked: (await real(gitDir)) !== (await real(commonDir)),
    branch: head.code === 0 && head.stdout.trim() !== '' ? head.stdout.trim() : null,
    defaultBranch: defaultName === '' ? null : defaultName,
    localMains: mains.stdout.split('\n').filter((b) => b === 'main' || b === 'master'),
    dirty: status.stdout.trim() !== '',
    gitError: null,
  };
}

const SESSION_ID = /^[\w-]{1,80}$/;

/**
 * The oldest Claude Code whose ~/.claude/sessions/<pid>.json sync-main was checked on: `jobId` and `cwd` there
 * (docs/claude-dependencies.md). An older one is named in a refusal about the session file.
 */
export const SESSION_FILE_VERSION = '2.1.330';

/**
 * Which session the command runs in, from its shell (CLAUDE_CODE_SESSION_ID and CLAUDE_PID, the claude process,
 * which must be one this command runs under: `self`'s ancestors in `parents`), and what Bulbboard and Claude
 * Code know of it: its kind in worker-kinds.json, found by the conversation or the short id (`jobId`) of
 * ~/.claude/sessions/<pid>.json, and the top of its working folder (`cwd` of that file, which a `cd` in the
 * shell does not move). `sessionProblem` says why the session could not be told, else null.
 */
export async function sessionFacts(
  env: NodeJS.ProcessEnv,
  claudeDir: string,
  kindsFile: string,
  ancestry: { self: number; parents: ReadonlyMap<number, number> },
  run: Runner = realRun,
): Promise<Pick<SyncFacts, 'kind' | 'sessionTop' | 'sessionProblem'>> {
  const unknown = (problem: string) => ({ kind: null, sessionTop: null, sessionProblem: problem });
  const sessionId = env.CLAUDE_CODE_SESSION_ID ?? '';
  const pid = /^[1-9]\d*$/.test(env.CLAUDE_PID ?? '') ? Number(env.CLAUDE_PID) : null;
  if (!SESSION_ID.test(sessionId) || pid === null) return unknown('CLAUDE_CODE_SESSION_ID or CLAUDE_PID is not set; run it from your Claude Code session');
  if (!underProcess(pid, ancestry.self, ancestry.parents)) return unknown(`CLAUDE_PID ${pid} is not a process this command runs under`);
  const where = `~/.claude/sessions/${pid}.json`;
  let file: Record<string, unknown>;
  try {
    file = JSON.parse(await readFile(path.join(claudeDir, 'sessions', `${pid}.json`), 'utf8'));
  } catch {
    return unknown(`${where} is missing or not JSON`);
  }
  if (typeof file !== 'object' || file === null) return unknown(`${where} is not a JSON object`);
  const version = typeof file.version === 'string' && /^\d+\.\d+\.\d+$/.test(file.version) ? file.version : null;
  const old = version && compareVersions(version, SESSION_FILE_VERSION) < 0 ? ` (Claude Code ${version}: sync-main was checked on ${SESSION_FILE_VERSION} and newer)` : '';
  if (file.pid !== pid || file.sessionId !== sessionId) return unknown(`${where} names another session${old}`);
  const jobId = typeof file.jobId === 'string' && SESSION_ID.test(file.jobId) ? file.jobId : null;
  const kinds = await WorkerKinds.load(kindsFile);
  const kind = kinds.kindNow({ id: jobId, sessionId });
  // A new start is kept under its short id only (src/workerKinds.ts): without jobId it cannot be found.
  if (kind === null && jobId === null) return unknown(`${where} has no jobId, so a worker started and not yet resumed cannot be found${old}`);
  if (typeof file.cwd !== 'string' || !path.isAbsolute(file.cwd)) return { ...unknown(`${where} has no cwd${old}`), kind };
  const top = await run('git', ['rev-parse', '--path-format=absolute', '--show-toplevel'], { cwd: file.cwd, timeoutMs: GIT_TIMEOUT_MS });
  return { kind, sessionTop: top.code === 0 && top.stdout.trim() !== '' ? await real(top.stdout.trim()) : null, sessionProblem: null };
}

/** Where the system's ps is: macOS and most Linux systems, then the rest. */
const PS_PATHS = ['/bin/ps', '/usr/bin/ps'];

/** Every process's parent, from ps; empty when ps fails (then no CLAUDE_PID is an ancestor, and sync-main refuses). */
export async function processParents(run: Runner): Promise<Map<number, number>> {
  // The system's ps by its path, not the first one on the caller's PATH.
  const bin = PS_PATHS.find((p) => existsSync(p));
  if (!bin) return new Map();
  const ps = await run(bin, ['-A', '-o', 'pid=,ppid='], { timeoutMs: GIT_TIMEOUT_MS, env: { LC_ALL: 'C' } });
  return ps.code === 0 ? parseParents(ps.stdout) : new Map();
}

/** Whether `pid` is an ancestor of `self` in `parents` (pid to parent pid). */
function underProcess(pid: number, self: number, parents: ReadonlyMap<number, number>): boolean {
  const seen = new Set<number>();
  for (let at = parents.get(self); at !== undefined && at > 1 && !seen.has(at); at = parents.get(at)) {
    if (at === pid) return true;
    seen.add(at);
  }
  return false;
}

export type MergeOutcome = { result: 'merged'; said: string } | { result: 'conflict'; files: string[] } | { result: 'failed'; said: string };

/**
 * What to merge: the default branch as origin has it now. With an origin, its default branch is fetched into
 * refs/remotes/origin/<base> (that one ref: no tags, no submodules) with the update fetch's environment (no program
 * from the repo's config, the person's credential helpers, no prompt for a password: GIT_ENV), and the full ref is
 * merged, so a local branch named `origin/<base>` is never taken for it; finished work is merged on origin, so the
 * local default branch is often behind. Without an origin, the local default branch. `failed`, with what the worker
 * does next, when origin is reached over a transport without authentication (git://, http://, ftp://), has no such
 * branch, or git could not list the remotes or fetch: nothing is merged then, as a stale default branch is what this
 * fetch is for.
 */
export async function baseToMerge(cwd: string, base: string, run: Runner = realRun): Promise<{ ref: string; shown: string } | { failed: string }> {
  const again = 'Run it again in a moment; if it keeps failing, report it.';
  const remotes = await run('git', ['remote'], { cwd, timeoutMs: GIT_TIMEOUT_MS });
  if (remotes.code !== 0) return { failed: `git remote failed: ${said(remotes)}. ${again}` };
  if (!remotes.stdout.split('\n').includes('origin')) return { ref: base, shown: base };
  // Every URL git may fetch from, as git rewrites them (insteadOf): one without authentication is refused, as the update fetch refuses it.
  const urls = await run('git', ['remote', 'get-url', '--all', 'origin'], { cwd, timeoutMs: GIT_TIMEOUT_MS, env: GIT_NO_PROGRAMS_ENV });
  if (urls.code !== 0) return { failed: `git remote get-url origin failed: ${said(urls)}. ${again}` };
  const scheme = urls.stdout.split('\n').map((u) => insecureTransport(u.trim())).find((s) => s !== null);
  if (scheme) {
    return { failed: `origin is reached over ${scheme}://, which has no authentication: anyone on the way could hand over another ${base}. sync-main fetches only over https, ssh or a local path; report it, running it again will not help.` };
  }
  // The update fetch's environment (src/updates.ts): no program from the repo's config, the person's credential helpers, and no prompt.
  const env = { ...(await safeGitEnv(run, cwd, GIT_TIMEOUT_MS, { credentials: true })), ...GIT_ENV };
  const tracking = `refs/remotes/origin/${base}`;
  const fetch = await run('git', ['fetch', '--quiet', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/heads/${base}:${tracking}`], { cwd, timeoutMs: GIT_TIMEOUT_MS, env });
  if (fetch.code === 0) return { ref: tracking, shown: `origin/${base}` };
  // Exit 2 of ls-remote --exit-code: origin answered, and has no such branch. Running it again would not help.
  const missing = await run('git', ['ls-remote', '--exit-code', '--heads', 'origin', `refs/heads/${base}`], { cwd, timeoutMs: GIT_TIMEOUT_MS, env });
  if (missing.code === 2) return { failed: `origin has no branch ${base}, the default branch here, so there is nothing of origin's to merge; report it, running it again will not help.` };
  return { failed: `git fetch origin ${base} failed: ${said(fetch)}. ${again}` };
}

/**
 * Merges `base` into the branch checked out in `cwd`. A conflict leaves the worktree in the merge, as git
 * does, with the files in conflict listed; any other failure says what git said.
 */
export async function mergeBase(cwd: string, base: string, run: Runner = realRun): Promise<MergeOutcome> {
  const merge = await run('git', ['merge', '--no-edit', '--no-stat', base], { cwd, timeoutMs: MERGE_TIMEOUT_MS, env: { GIT_MERGE_AUTOEDIT: 'no' } });
  if (merge.code === 0) return { result: 'merged', said: merge.stdout.trim().split('\n').at(-1) ?? '' };
  if (merge.timedOut) {
    return { result: 'failed', said: `it did not finish in ${MERGE_TIMEOUT_MS / 60_000} minutes and was stopped, so the worktree may be in the middle of the merge (MERGE_HEAD, or a .git/index.lock left behind): check git status before you go on` };
  }
  const unmerged = await run('git', ['diff', '--name-only', '--diff-filter=U'], { cwd, timeoutMs: GIT_TIMEOUT_MS });
  const files = unmerged.code === 0 ? unmerged.stdout.split('\n').filter((f) => f !== '') : [];
  return files.length > 0 ? { result: 'conflict', files } : { result: 'failed', said: said(merge) };
}

/** What the tests replace: the folder, the environment, the home folder, the process, git and where lines go. */
export interface SyncIo {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** The account's home folder; by default the one the system's user database gives, never $HOME. */
  home?: string;
  /** This process's id, whose ancestors CLAUDE_PID must be among. */
  self?: number;
  run?: Runner;
  out?: (line: string) => void;
  note?: (line: string) => void;
}

/**
 * The GIT_ variables sync-main runs git with: none changes which repo, configuration or programs git uses for
 * a merge with --no-edit and no terminal (Claude Code sets GIT_EDITOR in its shells). Any other GIT_ variable
 * (GIT_DIR, GIT_CONFIG_PARAMETERS, GIT_EXEC_PATH, GIT_SSH_COMMAND…) makes it refuse.
 */
export const GIT_HARMLESS: ReadonlySet<string> = new Set(['GIT_EDITOR', 'GIT_SEQUENCE_EDITOR', 'GIT_PAGER', 'GIT_TERMINAL_PROMPT', 'GIT_MERGE_AUTOEDIT']);

/**
 * The variables that would point sync-main at other folders than the default ones (or git at another repo), when set: it reads its
 * switch and the session's identity only from Bulbboard's default data folder and ~/.claude, never from
 * folders its caller names.
 */
export function redirectedBy(env: NodeJS.ProcessEnv, home: string): string[] {
  const names: string[] = [];
  if (chooseAppDir({ env, home }).source === 'env') names.push(`${ENV_PREFIX}HOME`);
  if (env.CLAUDE_CONFIG_DIR?.trim()) names.push('CLAUDE_CONFIG_DIR');
  for (const name of Object.keys(env).sort()) if (name.startsWith('GIT_') && !GIT_HARMLESS.has(name) && env[name] !== undefined) names.push(name);
  return names;
}

/** Runs `bulbboard sync-main <words>` and gives its exit code (SYNC_EXIT). */
export async function syncMainCli(words: string[], io: SyncIo = {}): Promise<number> {
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const run = io.run ?? realRun;
  const out = io.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const note = io.note ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (words.length > 0) {
    note(SYNC_USAGE);
    return SYNC_EXIT.refused;
  }
  // Fixed folders: the default data folder and ~/.claude of the account, whatever the caller's environment says.
  const home = io.home ?? userInfo().homedir;
  const redirected = redirectedBy(env, home);
  const paths = appPathsIn(chooseAppDir({ env: {}, home }).dir);
  const settings = await SettingsStore.load(paths.settings, {});
  const on = settings.get('syncMain') === 'on';
  const blank: SyncFacts = { redirected, on, sessionProblem: null, kind: null, sessionTop: null, top: null, linked: false, branch: null, defaultBranch: null, localMains: [], dirty: false, gitError: null };
  const facts: SyncFacts =
    on && redirected.length === 0
      ? {
          ...blank,
          // CLAUDE_CONFIG_DIR is unset here (redirected refuses it), so this is ~/.claude of the account.
          ...(await sessionFacts(env, claudeConfigDir(env, home), path.join(paths.dir, 'worker-kinds.json'), { self: io.self ?? process.pid, parents: await processParents(run) }, run)),
          ...(await gitFacts(cwd, run)),
        }
      : blank;
  const decision = decide(facts, settings.operator());
  if (!decision.ok) {
    note(decision.why);
    return SYNC_EXIT.refused;
  }
  const base = await baseToMerge(cwd, decision.base, run);
  if ('failed' in base) {
    note(`sync-main: nothing was merged: ${base.failed}`);
    return SYNC_EXIT.stopped;
  }
  const outcome = await mergeBase(cwd, base.ref, run);
  if (outcome.result === 'merged') {
    out(`sync-main: merged ${base.shown} into ${decision.branch}: ${outcome.said}`);
    return SYNC_EXIT.merged;
  }
  if (outcome.result === 'failed') {
    note(`sync-main: git merge ${base.shown} failed: ${outcome.said}`);
    return SYNC_EXIT.stopped;
  }
  note(
    [
      `sync-main: merging ${base.shown} into ${decision.branch} stopped at a conflict; the worktree is in the middle of the merge. Files in conflict:`,
      ...outcome.files.map((f) => `  ${f}`),
      'Resolve each, git add it, then finish with git commit --no-edit (git merge --continue and git merge --abort ask for permission).',
    ].join('\n'),
  );
  return SYNC_EXIT.stopped;
}
