// `bulbboard push-branch`: a worker pushes its own branch to origin and opens or updates its pull request
// without a permission prompt. Merging stays with the person: this command never merges, and `git push`,
// `git merge`, `gh pr create` and `gh pr merge` typed by the worker keep asking (OUTWARD and the outward hook,
// src/workerSettings.ts). A worker's --settings allow this one exact command (PUSH_BRANCH_RULE), so everything
// else is checked here, each time it runs:
// - sync-main's checks (src/syncMain.ts, `decide`): the Settings switch (pushBranch, off by default), read now;
//   the session is a worker Bulbboard started, never a read-only one; the folder is its own linked worktree;
//   HEAD a branch of its own, never the default branch, main or master; a clean tree; no variable pointing it at
//   other folders or git at another repo, configuration or program;
// - origin is a GitHub repo, and its push URL the same repo: only origin, and the pull request opens there;
// - no pull request of this branch was closed or merged: the person's no, or a branch already shipped.
// Then `git push origin refs/heads/<b>:refs/heads/<b>`: that branch only, to the same name, never forced, no
// tags, no submodules. A pull request of this branch that is open gets the push, and the title and body of
// `$CLAUDE_JOB_DIR/tmp/pull-request.md` when the worker wrote it (first line the title, the rest the body);
// with none open, one is opened into the default branch with that text, and without the file nothing is pushed.
// No argument: the worker is the session it runs in. No server needed.
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { chooseAppDir } from './brand.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import { appPathsIn } from './paths.ts';
import { type Runner, run as realRun } from './run.ts';
import { SettingsStore } from './settings.ts';
import { type DecideWords, type SyncFacts, type SyncIo, decide, gitFacts, processParents, redirectedBy, sessionFacts } from './syncMain.ts';
import { PR_TEXT_FILE } from './workerBrief.ts';

/** The exit codes: pushed (and the pull request opened or updated), stopped (git or gh failed on the way), refused (or used wrongly). */
export const PUSH_EXIT = { pushed: 0, stopped: 1, refused: 2 } as const;

export const PUSH_USAGE = 'Usage: bulbboard push-branch (no arguments; run it in your own worktree)';

/** The most of the file it reads: a pull request body, not a log. */
const MAX_TEXT = 64 * 1024;
/** How long one git or gh command that reads, or opens a pull request, may take. */
const READ_TIMEOUT_MS = 120_000;
/** How long the push may take: long, as it runs the repo's pre-push hook, which may run tests. */
const PUSH_TIMEOUT_MS = 30 * 60_000;
/** The most of git's or gh's own words a line repeats. */
const MAX_SAID = 400;

export const PUSH_WORDS: DecideWords = {
  nothing: 'push-branch: nothing was pushed',
  runs: "push-branch reads its switch and your session only from Bulbboard's default data folder and ~/.claude, and runs git only on the folder's own repo",
  off: 'pushing and opening pull requests without asking is off (Settings, Sessions Bulbboard starts)',
  ask: (operator) => `Leave the push and the pull request to ${operator}; git push and gh pr create ask for permission.`,
  readOnly: 'a read-only task may not push',
};

const said = (r: { stdout: string; stderr: string; spawnError: string | null; timedOut: boolean }) =>
  (r.spawnError ?? (r.timedOut ? 'timed out' : `${r.stderr.trim() || r.stdout.trim()}`)).replace(/\s+/g, ' ').slice(0, MAX_SAID) || 'no output';

/**
 * The GitHub repo of a remote URL as gh's `--repo` takes it, `host/owner/repo`, or null for anything else (a
 * local path, another kind of URL). Only the forms with a host: `https://`, `ssh://` and `user@host:owner/repo`.
 */
export function githubRepo(url: string): string | null {
  const name = String.raw`([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$`;
  const forms = [new RegExp(String.raw`^(?:https|ssh):\/\/(?:[^@/\s]+@)?([\w.-]+)(?::\d+)?\/${name}`), new RegExp(String.raw`^[\w.-]+@([\w.-]+):\/?${name}`)];
  for (const form of forms) {
    const m = form.exec(url.trim());
    if (m && m[3] !== '.' && m[3] !== '..') return `${m[1]!.toLowerCase()}/${m[2]}/${m[3]}`;
  }
  return null;
}

/** The title (first line, a leading `#` heading mark dropped) and the body (the rest) of the pull request text; null without a title. */
export function prText(raw: string): { title: string; body: string } | null {
  const [first = '', ...rest] = raw.replace(/\r\n/g, '\n').split('\n');
  const title = first.replace(/^#+\s*/, '').trim();
  return title === '' ? null : { title, body: rest.join('\n').trim() };
}

/** The worker's job folder, when CLAUDE_JOB_DIR names one in Claude Code's own jobs folder (docs/claude-dependencies.md); else null. */
export function jobDir(env: NodeJS.ProcessEnv, claudeDir: string): string | null {
  const dir = env.CLAUDE_JOB_DIR;
  if (!dir || !path.isAbsolute(dir)) return null;
  const resolved = path.resolve(dir);
  return path.dirname(resolved) === path.join(claudeDir, 'jobs') && /^[\w-]{1,80}$/.test(path.basename(resolved)) ? resolved : null;
}

/** A pull request of the branch, as gh lists it. */
interface Listed {
  number: number;
  url: string;
  state: string;
  isCrossRepository: boolean;
}

/** The pull requests whose head is this repo's branch (not a fork's of the same name), from `gh pr list --json`; null when it is not that JSON. */
function ownPullRequests(stdout: string): Listed[] | null {
  try {
    const list = JSON.parse(stdout) as unknown;
    if (!Array.isArray(list)) return null;
    const ok = list.filter((p): p is Listed => typeof p === 'object' && p !== null && typeof p.number === 'number' && typeof p.url === 'string' && typeof p.state === 'string');
    return ok.length === list.length ? ok.filter((p) => p.isCrossRepository !== true) : null;
  } catch {
    return null;
  }
}

/** Runs `bulbboard push-branch <words>` and gives its exit code (PUSH_EXIT). */
export async function pushBranchCli(words: string[], io: SyncIo = {}): Promise<number> {
  const env = io.env ?? process.env;
  const cwd = io.cwd ?? process.cwd();
  const run: Runner = io.run ?? realRun;
  const out = io.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const note = io.note ?? ((line: string) => process.stderr.write(`${line}\n`));
  if (words.length > 0) {
    note(PUSH_USAGE);
    return PUSH_EXIT.refused;
  }
  // Fixed folders: the default data folder and ~/.claude of the account, whatever the caller's environment says.
  const home = io.home ?? userInfo().homedir;
  const redirected = redirectedBy(env, home);
  const paths = appPathsIn(chooseAppDir({ env: {}, home }).dir);
  const settings = await SettingsStore.load(paths.settings, {});
  const operator = settings.operator();
  const on = settings.get('pushBranch') === 'on';
  const claudeDir = claudeConfigDir(env, home);
  const blank: SyncFacts = { redirected, on, sessionProblem: null, kind: null, sessionTop: null, top: null, linked: false, branch: null, defaultBranch: null, localMains: [], dirty: false, gitError: null };
  const facts: SyncFacts =
    on && redirected.length === 0
      ? {
          ...blank,
          ...(await sessionFacts(env, claudeDir, path.join(paths.dir, 'worker-kinds.json'), { self: io.self ?? process.pid, parents: await processParents(run) }, run)),
          ...(await gitFacts(cwd, run)),
        }
      : blank;
  const decision = decide(facts, operator, PUSH_WORDS);
  const refuse = (why: string) => {
    note(`${PUSH_WORDS.nothing}: ${why}`);
    return PUSH_EXIT.refused;
  };
  if (!decision.ok) {
    note(decision.why);
    return PUSH_EXIT.refused;
  }
  const { branch, base } = decision;
  const git = (args: string[], timeoutMs = READ_TIMEOUT_MS) => run('git', args, { cwd, timeoutMs, env: { GIT_TERMINAL_PROMPT: '0' } });
  const gh = (args: string[]) => run('gh', args, { cwd, timeoutMs: READ_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: '1' } });

  // Only origin, and the pull request in the repo the push reaches.
  const fetchUrl = await git(['remote', 'get-url', 'origin']);
  const pushUrl = await git(['remote', 'get-url', '--push', 'origin']);
  if (fetchUrl.code !== 0 || pushUrl.code !== 0) return refuse(`this repo has no remote named origin (git remote get-url origin: ${said(fetchUrl.code !== 0 ? fetchUrl : pushUrl)}).`);
  const repo = githubRepo(fetchUrl.stdout);
  if (repo === null) return refuse(`origin is not a GitHub repo (${fetchUrl.stdout.trim()}), so gh cannot open a pull request there. ${PUSH_WORDS.ask(operator)}`);
  if (githubRepo(pushUrl.stdout) !== repo) return refuse(`origin pushes to ${pushUrl.stdout.trim()}, another repo than ${repo}. ${PUSH_WORDS.ask(operator)}`);

  // The pull request's text, from the worker's own job tmp folder.
  const dir = jobDir(env, claudeDir);
  const textFile = dir === null ? null : path.join(dir, 'tmp', PR_TEXT_FILE);
  const raw = textFile === null ? null : await readFile(textFile).then((b) => b.subarray(0, MAX_TEXT).toString('utf8'), () => null);
  const text = raw === null ? null : prText(raw);
  const where = textFile ?? `$CLAUDE_JOB_DIR/tmp/${PR_TEXT_FILE}`;

  const listed = await gh(['pr', 'list', `--repo=${repo}`, `--head=${branch}`, '--state=all', '--limit=20', '--json=number,url,state,isCrossRepository']);
  const prs = listed.code === 0 ? ownPullRequests(listed.stdout) : null;
  if (prs === null) return refuse(`gh pr list failed: ${said(listed)}`);
  const open = prs.find((p) => p.state === 'OPEN');
  const shipped = prs.find((p) => p.state !== 'OPEN');
  // What follows the push, settled before it: a refusal pushes nothing.
  let after: { gh: string[]; done: string };
  if (open) {
    const has = `pushed ${branch} to origin; pull request #${open.number} has it`;
    after =
      text === null
        ? { gh: [], done: `${has}: ${open.url}` }
        : { gh: ['pr', 'edit', String(open.number), `--repo=${repo}`, `--title=${text.title}`, `--body=${text.body}`], done: `${has}, with the title and body of ${where}: ${open.url}` };
  } else if (shipped) {
    return refuse(`pull request #${shipped.number} of ${branch} is ${shipped.state.toLowerCase()} (${shipped.url}), so no new one is opened. ${PUSH_WORDS.ask(operator)}`);
  } else if (text === null) {
    const why = dir === null ? 'CLAUDE_JOB_DIR is not your job folder in ~/.claude/jobs, so the pull request text cannot be found' : raw === null ? `${where} is missing` : `${where} has no title on its first line`;
    return refuse(`no pull request of ${branch} is open, and ${why}. Write the title on its first line and the body below it, then run push-branch again.`);
  } else {
    after = { gh: ['pr', 'create', `--repo=${repo}`, `--base=${base}`, `--head=${branch}`, `--title=${text.title}`, `--body=${text.body}`], done: `pushed ${branch} to origin and opened a pull request into ${base}` };
  }

  // That branch only, to the same name on origin: no `+`, no --force, no tags or submodules it would bring along.
  const push = await git(['push', '--no-follow-tags', '--recurse-submodules=no', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], PUSH_TIMEOUT_MS);
  if (push.code !== 0) {
    note(`push-branch: git push of ${branch} to origin failed, and nothing is forced: ${said(push)}`);
    return PUSH_EXIT.stopped;
  }
  if (after.gh.length === 0) {
    out(`push-branch: ${after.done}`);
    return PUSH_EXIT.pushed;
  }
  const done = await gh(after.gh);
  if (done.code !== 0) {
    note(`push-branch: pushed ${branch} to origin, but gh ${after.gh.slice(0, 2).join(' ')} failed: ${said(done)}`);
    return PUSH_EXIT.stopped;
  }
  // gh pr create prints the new pull request's address last.
  out(`push-branch: ${after.done}${open ? '' : `: ${done.stdout.trim().split('\n').at(-1) ?? ''}`}`);
  return PUSH_EXIT.pushed;
}
