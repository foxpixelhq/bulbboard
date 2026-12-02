// `bulbboard push-branch`: a worker pushes its own branch to origin and opens or updates its pull request
// without a permission prompt. Merging stays with the person: this command never merges, and `git push`,
// `git merge`, `gh pr create` and `gh pr merge` typed by the worker keep asking (OUTWARD and the outward hook,
// src/workerSettings.ts). A worker's --settings allow this one exact command (PUSH_BRANCH_RULE), so everything
// else is checked here, each time it runs:
// - sync-main's checks (src/syncMain.ts, `decide`): the Settings switch (pushBranch, off by default), read now;
//   the session is a worker Bulbboard started, never a read-only one; the folder is its own linked worktree;
//   HEAD a branch of its own, never the default branch, main or master; a clean tree; no variable pointing it at
//   other folders or git at another repo, configuration or program;
// - HEAD is the branch the server recorded as the worker's own (src/workerKinds.ts): one its repo did not have when
//   the worker started, the one its shell hook lets it move (src/refGuard.ts);
// - origin is one github.com repo, every push URL of it the same repo, and the same as origin named when the worker
//   started (worker-kinds.json, originAtStart): only origin, and the pull request opens there;
// - no pull request of this branch was closed or merged: the person's no, or a branch already shipped.
// Then `git push origin refs/heads/<b>:refs/heads/<b>`: that branch only, to the same name, never forced, no
// tags, no submodules. A pull request of this branch that is open gets the push, and the title and body of
// `$CLAUDE_JOB_DIR/tmp/pull-request.md` when the worker wrote it (first line the title, the rest the body);
// with none open, one is opened into the default branch with that text, and without the file nothing is pushed.
// An open pull request with GitHub's auto-merge on (src/autoMerge.ts) has it turned off before the push: the gate that
// let it merge by itself saw the commit before this one.
// No argument: the worker is the session it runs in. No server needed.
import { readFile } from 'node:fs/promises';
import { userInfo } from 'node:os';
import path from 'node:path';
import { chooseAppDir } from './brand.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import { appendLog } from './autoMerge.ts';
import { appPathsIn } from './paths.ts';
import { ghAdvice } from './ghReady.ts';
import { ownBranch } from './refGuard.ts';
import { type Runner, run as realRun } from './run.ts';
import { SettingsStore } from './settings.ts';
import { type DecideWords, type SyncFacts, type SyncIo, decide, gitFacts, processParents, redirectedBy, sessionFacts } from './syncMain.ts';
import { PR_TEXT_FILE } from './workerBrief.ts';
import { type OriginRepos, WorkerKinds } from './workerKinds.ts';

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
 * The github.com repo of a remote URL, `owner/repo`, or null for anything else: another host (an ssh alias of
 * github.com among them), a local path, another kind of URL. Only the forms with a host: `https://`, `ssh://` and
 * `user@host:owner/repo`.
 */
export function githubRepo(url: string): string | null {
  const name = String.raw`([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$`;
  // The scp form's user starts with a letter, digit or underscore: a URL that starts with `-` would be read by git as an option.
  const forms = [new RegExp(String.raw`^(?:https|ssh):\/\/(?:[^@/\s]+@)?([\w.-]+)(?::\d+)?\/${name}`), new RegExp(String.raw`^\w[\w.-]*@([\w.-]+):\/?${name}`)];
  for (const form of forms) {
    const m = form.exec(url.trim());
    if (m && m[1]!.toLowerCase() === 'github.com' && m[3] !== '.' && m[3] !== '..') return `${m[2]}/${m[3]}`;
  }
  return null;
}

/**
 * origin's URLs now, every one (`--all`: git pushes to each push URL), fetch and push, as github.com repos (null for
 * any other) with the URLs themselves for a refusal; `failed` when git cannot list them (no origin). A worker's start
 * keeps the repos (src/workerKinds.ts, originAtStart), and push-branch pushes only while origin names the same.
 */
export async function readOrigin(cwd: string, run: Runner): Promise<{ repos: OriginRepos; urls: { fetch: string[]; push: string[] } } | { failed: string }> {
  const list = async (push: boolean) => {
    const r = await run('git', ['remote', 'get-url', '--all', ...(push ? ['--push'] : []), 'origin'], { cwd, timeoutMs: READ_TIMEOUT_MS, env: { GIT_TERMINAL_PROMPT: '0' } });
    return r.code === 0 ? r.stdout.split('\n').map((u) => u.trim()).filter((u) => u !== '') : said(r);
  };
  const fetch = await list(false);
  const push = await list(true);
  if (typeof fetch === 'string' || typeof push === 'string') return { failed: typeof fetch === 'string' ? fetch : (push as string) };
  return { repos: { fetch: fetch.map(githubRepo), push: push.map(githubRepo) }, urls: { fetch, push } };
}

/** URLs as a refusal prints them: without what stands before `@` in an `https://` or `ssh://` URL, which may be a token. */
export const shown = (urls: readonly string[]) => urls.map((u) => u.replace(/^([a-z][\w+.-]*:\/\/)[^@/\s]*@/i, '$1'));

/** origin's repos as a refusal names them: `owner/repo` on github.com, else "another host". */
const named = (o: OriginRepos) => {
  const list = (rs: (string | null)[]) => rs.map((r) => (r === null ? 'another host' : `github.com/${r}`)).join(', ') || 'none';
  return `${list(o.fetch)} (push: ${list(o.push)})`;
};

/** The title (first line, a leading `#` heading mark dropped) and the body (the rest) of the pull request text; null without a title. */
export function prText(raw: string): { title: string; body: string } | null {
  const [first = '', ...rest] = raw.replace(/\r\n/g, '\n').split('\n');
  const title = first.replace(/^#+\s*/, '').trim();
  return title === '' ? null : { title, body: rest.join('\n').trim() };
}

/**
 * The short id of the session (`jobId` of ~/.claude/sessions/<CLAUDE_PID>.json, which sessionFacts has already matched
 * to this session), or null. Its job folder, `~/.claude/jobs/<short id>`, is what Claude Code names CLAUDE_JOB_DIR
 * (docs/claude-dependencies.md): read from there, not from a variable the worker could set.
 */
async function sessionJobId(env: NodeJS.ProcessEnv, claudeDir: string): Promise<string | null> {
  try {
    const file = JSON.parse(await readFile(path.join(claudeDir, 'sessions', `${env.CLAUDE_PID}.json`), 'utf8')) as { jobId?: unknown };
    return typeof file.jobId === 'string' && /^[\w-]{1,80}$/.test(file.jobId) ? file.jobId : null;
  } catch {
    return null;
  }
}

/** A pull request of the branch, as gh lists it. */
interface Listed {
  number: number;
  url: string;
  state: string;
  isCrossRepository: boolean;
  /** Set while GitHub's auto-merge is on for it (src/autoMerge.ts); null or missing otherwise. */
  autoMergeRequest?: unknown;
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

  // The branch the server recorded as this worker's own (src/workerKinds.ts, pinBranch): a branch its repo did not have
  // when the worker started, never the default branch, main or master; the same one its shell hook lets it move.
  const jobId = await sessionJobId(env, claudeDir);
  const own = ownBranch({ kindsFile: path.join(paths.dir, 'worker-kinds.json'), sessionId: env.CLAUDE_CODE_SESSION_ID ?? null, jobId, sessionCwd: facts.sessionTop });
  if (own?.branch !== branch || own.others) {
    const recorded = own?.branch ? `Bulbboard recorded ${own.branch} as yours` : 'Bulbboard has not recorded a branch of yours yet (it does once it sees your worktree on a new branch; try again in a minute)';
    return refuse(`${branch} is not your own branch: ${recorded}.`);
  }

  // Only origin, every URL of it the same github.com repo, the one it named when the worker started: a worker that
  // points origin elsewhere (git remote set-url, which its shell hook does not hold) pushes nothing.
  const origin = await readOrigin(cwd, run);
  if ('failed' in origin) return refuse(`this repo has no remote named origin (git remote get-url origin: ${origin.failed}).`);
  const { repos, urls } = origin;
  const repoName = repos.fetch[0] ?? null;
  if (repoName === null || repos.fetch.length !== 1) return refuse(`origin is not one github.com repo (${shown(urls.fetch).join(', ') || 'no URL'}), so gh cannot open a pull request there. ${PUSH_WORDS.ask(operator)}`);
  const elsewhere = urls.push.filter((_, i) => repos.push[i] !== repoName);
  if (urls.push.length === 0 || elsewhere.length > 0) return refuse(`origin pushes to ${shown(elsewhere).join(', ') || 'no URL'}, another repo than github.com/${repoName}. ${PUSH_WORDS.ask(operator)}`);
  const atStart = (await WorkerKinds.load(path.join(paths.dir, 'worker-kinds.json'))).originNow({ id: jobId, sessionId: env.CLAUDE_CODE_SESSION_ID ?? '' });
  if (atStart === null) return refuse(`Bulbboard did not keep what origin named when this worker started (one started before it did), so it cannot tell origin was not changed since. ${PUSH_WORDS.ask(operator)}`);
  if (JSON.stringify(atStart) !== JSON.stringify(repos)) return refuse(`origin changed since this worker started: it named ${named(atStart)}, and names ${named(repos)} now. ${PUSH_WORDS.ask(operator)}`);
  const repo = `github.com/${repoName}`;

  // The pull request's text, from the worker's own job tmp folder.
  const textFile = jobId === null ? null : path.join(claudeDir, 'jobs', jobId, 'tmp', PR_TEXT_FILE);
  const raw = textFile === null ? null : await readFile(textFile).then((b) => b.subarray(0, MAX_TEXT).toString('utf8'), () => null);
  const text = raw === null ? null : prText(raw);
  const where = textFile ?? `$CLAUDE_JOB_DIR/tmp/${PR_TEXT_FILE}`;

  // gh installed and logged in to github.com, said as Settings and Health say it (src/ghReady.ts), before any push.
  const notReady = await ghAdvice(run);
  if (notReady !== null) return refuse(`${notReady} Until then ${PUSH_WORDS.ask(operator).replace(/^L/, 'l')}`);

  // Whether auto-merge is on for it is asked only while Merge pull requests when CI is green is on (src/autoMerge.ts), and
  // a gh that does not know the field is asked again without it: push-branch works on any gh that lists pull requests.
  const list = (fields: string) => gh(['pr', 'list', `--repo=${repo}`, `--head=${branch}`, '--state=all', '--limit=20', `--json=${fields}`]);
  const plain = 'number,url,state,isCrossRepository';
  let listed = await list(settings.get('autoMerge') === 'on' ? `${plain},autoMergeRequest` : plain);
  if (listed.code !== 0 && /autoMergeRequest/.test(said(listed))) listed = await list(plain);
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
    const why = textFile === null ? 'your session file has no jobId, so your job folder is unknown' : raw === null ? `${where} is missing` : `${where} has no title on its first line`;
    return refuse(`no pull request of ${branch} is open, and ${why}. Write the title on its first line and the body below it, then run push-branch again.`);
  } else {
    after = { gh: ['pr', 'create', `--repo=${repo}`, `--base=${base}`, `--head=${branch}`, `--title=${text.title}`, `--body=${text.body}`], done: `pushed ${branch} to origin and opened a pull request into ${base}` };
  }

  // git rewrites a URL given on the command line too (url.<base>.insteadOf and pushInsteadOf): the URLs checked above
  // are already rewritten once, so a rule that matches one of them again would send the push elsewhere. Read last,
  // right before the push.
  // Why a push to `url` would go elsewhere than the URL itself, read again right before each push; null when it would not.
  // `--null`: an entry ends with NUL and its key with a newline, so a value with a newline in it cannot hide a rule.
  // A rule without a value, or an empty one, is a prefix of every URL.
  const rewrites = async (url: string): Promise<string | null> => {
    const rules = await git(['config', '--null', '--get-regexp', String.raw`^url\..*\.(push)?insteadof$`]);
    if (rules.code !== 0 && rules.code !== 1) return `git config --get-regexp failed: ${said(rules)}`;
    const prefixes = rules.stdout.split('\0').filter((e) => e !== '').map((e) => (e.includes('\n') ? e.slice(e.indexOf('\n') + 1) : ''));
    return prefixes.some((p) => url.startsWith(p)) ? `a url.*.insteadOf or pushInsteadOf rule of git's config would rewrite ${shown([url])[0]} again when it is pushed to. ${PUSH_WORDS.ask(operator)}` : null;
  };
  const pushTo = [...new Set(urls.push)];

  // Auto-merge on for the open pull request (src/autoMerge.ts): its gate saw the commit it has now, not the one this
  // pushes, so it goes off before the push, and the orchestrator asks for a gate of the new commit. Not off: no push.
  if (open?.autoMergeRequest) {
    const off = await gh(['pr', 'merge', String(open.number), `--repo=${repo}`, '--disable-auto']);
    if (off.code !== 0) return refuse(`auto-merge is on for pull request #${open.number}, and gh pr merge --disable-auto failed: ${said(off)}. ${PUSH_WORDS.ask(operator)}`);
    await appendLog(paths.autoMerge, { at: Date.now(), event: 'disabled', repo: repoName, pr: open.number, url: open.url, sha: null, task: null, gate: null, by: 'push-branch', why: `a new push of ${branch}, which no gate has seen` }).catch(() => {});
    note(`push-branch: turned auto-merge off on pull request #${open.number}: the new commits need a milestone gate before it goes on again.`);
  }

  // That branch only, to the same name, to each push URL checked above, by the URL itself and not by the name origin:
  // a change of origin while this runs (a command the worker left running) moves nothing. No `+`, no --force, no tags
  // or submodules it would bring along.
  for (const [i, url] of pushTo.entries()) {
    const why = await rewrites(url);
    if (why !== null && i === 0) return refuse(why);
    if (why !== null) {
      note(`push-branch: pushed ${branch} to ${shown(pushTo.slice(0, i)).join(', ')}, then stopped: ${why}`);
      return PUSH_EXIT.stopped;
    }
    const push = await git(['push', '--no-follow-tags', '--recurse-submodules=no', url, `refs/heads/${branch}:refs/heads/${branch}`], PUSH_TIMEOUT_MS);
    if (push.code !== 0) {
      note(`push-branch: git push of ${branch} to origin failed, and nothing is forced: ${said(push)}`);
      return PUSH_EXIT.stopped;
    }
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
