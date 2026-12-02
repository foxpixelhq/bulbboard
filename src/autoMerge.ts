// `bulbboard auto-merge`: the orchestrator turns on GitHub's auto-merge for one of the owner's own pull requests, so
// GitHub merges it once its required checks pass. Off by default (Settings, Merge pull requests when CI is green), and
// the only way Bulbboard turns auto-merge on: the orchestrator's rules say it never runs `gh pr merge` itself, and a
// worker's `gh pr merge` asks the person (src/workerSettings.ts). Everything that decides whether a pull request
// qualifies is checked here, in code, each time, never left to the orchestrator's prompt:
// - the setting is on, read now;
// - the caller is the orchestrator (src/actions/autoMerge.ts), never a worker;
// - the pull request is open, not a draft, its author is the account gh is logged in as, and its head branch is in
//   the same repo (no fork, no outside contributor);
// - no file it changes (or renames away from) is under .github/, scripts/, or is a package.json, package-lock.json,
//   tsconfig*.json or CODEOWNERS: those build, test or release the project, and change who may merge;
// - the milestone gate of its task (`bulbboard review <branch> --task <id>`) reviewed exactly the pull request's head
//   commit, every review of that task at that commit is finished, and none has a MUST or rejects the work.
// Every enable, every branch update and every disable is one line of auto-merge.jsonl in Bulbboard's data folder
// (the activity log: the pull request, the commit, the gate's reviews and verdicts) and one line of server.log.
// Turning the setting off disables auto-merge on every pull request the log holds as enabled (disableAll), and so
// does a start of the server with the setting off. A pull request that falls behind its base branch is brought up to
// date with GitHub's update-branch, only of the head it read (GitHub merges the base into it), as a ruleset that wants branches up to date
// would otherwise hold it forever; the orchestrator runs the command again after another pull request merged.
import { appendFile, readFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import type { ActionResult } from './control.ts';
import { ghAdvice } from './ghReady.ts';
import type { ReviewFile } from './review.ts';
import type { Runner } from './run.ts';

/** How long one gh call may take. */
const GH_TIMEOUT_MS = 120_000;
/** The most of gh's own words a refusal repeats. */
const MAX_SAID = 400;
/** A full commit id, the only form put into a GitHub API path. */
const SHA = /^[0-9a-f]{40}$/;

/** Who wrote a line of the log: the command (the orchestrator, or the person on the page), the setting turned off, a server start, or push-branch before a new push. */
export type LogBy = 'orchestrator' | 'page' | 'setting' | 'start' | 'push-branch';

/** One review of the gate, as the log keeps it. */
export interface GateReview {
  review: string;
  verdict: string;
  must: number;
  should: number;
}

/** One line of auto-merge.jsonl. */
export interface LogLine {
  at: number;
  /** enabled: auto-merge turned on; updated: the base branch merged into the pull request; disabled: auto-merge turned off. */
  event: 'enabled' | 'updated' | 'disabled';
  /** owner/name on github.com. */
  repo: string;
  pr: number;
  url: string;
  /** The pull request's head commit at the time; null where it was not read (a disable). */
  sha: string | null;
  task: string | null;
  /** The gate's reviews on an enable; null otherwise. */
  gate: GateReview[] | null;
  by: LogBy;
  /** Why it was disabled, or what else is worth keeping; null for none. */
  why: string | null;
}

/** The paths a pull request merged by itself may not change, and the rule each falls under; null when it may. Root folders and file names in any folder; case ignored, as a safe side. */
export function protectedRule(file: string): string | null {
  const p = file.replace(/^\.?\/+/, '');
  const lower = p.toLowerCase();
  const base = lower.slice(lower.lastIndexOf('/') + 1);
  if (lower === '.github' || lower.startsWith('.github/')) return '.github/**';
  if (lower === 'scripts' || lower.startsWith('scripts/')) return 'scripts/**';
  if (base === 'package.json') return 'package.json';
  if (base === 'package-lock.json') return 'package-lock.json';
  if (/^tsconfig.*\.json$/.test(base)) return 'tsconfig*.json';
  if (base === 'codeowners') return 'CODEOWNERS';
  return null;
}

/** A pull request as the command names it: `12`, `#12` or its github.com address in `repo` (owner/name). */
export function parsePr(value: string, repo: string): number | { error: string } {
  const v = value.trim();
  const plain = /^#?(\d{1,9})$/.exec(v);
  if (plain) return Number(plain[1]);
  const url = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/(\d{1,9})\/?$/i.exec(v);
  if (url && url[1]!.toLowerCase() === repo.toLowerCase()) return Number(url[2]);
  if (url) return { error: `${v} is a pull request of github.com/${url[1]}, not of github.com/${repo}.` };
  return { error: `Name the pull request by its number (12, #12) or its address on github.com/${repo}.` };
}

/** The log's lines, oldest first; a line that is not one is skipped. */
export async function readLog(file: string): Promise<LogLine[]> {
  const raw = await readFile(file, 'utf8').catch(() => '');
  const lines: LogLine[] = [];
  for (const text of raw.split('\n')) {
    if (text.trim() === '') continue;
    try {
      const v = JSON.parse(text) as Partial<LogLine>;
      if (typeof v.at === 'number' && typeof v.repo === 'string' && typeof v.pr === 'number' && (v.event === 'enabled' || v.event === 'updated' || v.event === 'disabled')) lines.push(v as LogLine);
    } catch {
      // A torn or hand-made line: not one of ours.
    }
  }
  return lines;
}

/** Adds a line: appended in one write, so the server and push-branch can both write without losing one; private. */
export async function appendLog(file: string, line: LogLine): Promise<void> {
  await appendFile(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
}

/** The pull requests whose last line is an enable or an update: those Bulbboard turned auto-merge on for and did not turn off since. */
export function stillEnabled(lines: readonly LogLine[]): LogLine[] {
  const last = new Map<string, LogLine>();
  for (const l of lines) last.set(`${l.repo.toLowerCase()}#${l.pr}`, l);
  return [...last.values()].filter((l) => l.event !== 'disabled');
}

/** The log as `auto-merge --list` prints it, newest last. */
export function logText(lines: readonly LogLine[]): string {
  if (lines.length === 0) return 'Bulbboard has not turned auto-merge on for any pull request.';
  return lines
    .map((l) => {
      const when = new Date(l.at).toISOString().replace('T', ' ').slice(0, 16);
      const sha = l.sha ? ` at ${l.sha.slice(0, 12)}` : '';
      const gate = l.gate ? `; gate ${l.gate.map((g) => `${g.review} ${g.verdict}, ${g.must} MUST`).join('; ')}` : '';
      const task = l.task ? ` (${l.task})` : '';
      return `${when}  ${l.event.padEnd(8)} ${l.repo}#${l.pr}${task}${sha}${gate}, by ${l.by}${l.why ? `: ${l.why}` : ''}`;
    })
    .join('\n');
}

/** A folder as the same folder under any name: a link in the path leads to the same real one. */
const real = (p: string) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

/** The one seat of a review against a task (src/review.ts SPEC_ROLE), and the seat a council must have to stand as a gate. */
const GATE_SEAT = 'spec-conformance';
const SECURITY_SEAT = 'security-engineer';

/**
 * Whether a review has the milestone gate's shape and origin: started by the person on the page or by the orchestrator
 * (never by another session, nor one whose starter was not kept), with no focus areas, and either the one seat that
 * checks the work against its task or a council with a security seat. Null when it has; else why not.
 */
export function notAGate(f: ReviewFile): string | null {
  const r = f.record;
  if (r.startedBy !== 'orchestrator' && r.startedBy !== 'page') return r.startedBy ? `it was started by ${r.startedBy === 'cli' ? 'a command outside every session' : 'a session'}, not by the orchestrator` : 'Bulbboard did not keep who started it';
  if (r.focus.length > 0) return `it was given focus areas (${r.focus.join(', ')})`;
  const roles = r.seats.map((s) => s.role);
  if (!((roles.length === 1 && roles[0] === GATE_SEAT) || roles.includes(SECURITY_SEAT))) return `its seats (${roles.join(', ') || 'none'}) are neither the one task check nor a council with a security seat`;
  return null;
}

/**
 * The milestone gate of `task` for commit `sha` of the repo at `repoPath`: the reviews of the task (not an analysis or a
 * legal research) whose target was exactly that commit of that repo and that have the gate's shape and origin
 * (notAGate). At least one, all finished, none with a MUST or a verdict that rejects the work; a MUST in any other
 * review of the task at that commit stops it too.
 */
export function gateOf(files: readonly ReviewFile[], o: { task: string; repoPath: string; sha: string }): { ok: true; reviews: GateReview[] } | { ok: false; why: string } {
  const repo = real(o.repoPath);
  const ofTask = files.filter((f) => f.record.task === o.task && (f.record.kind ?? 'review') === 'review');
  const atSha = ofTask.filter((f) => f.record.target.kind === 'ref' && f.record.target.head === o.sha && real(f.record.target.repo) === repo);
  const short = o.sha.slice(0, 12);
  const rejects = (f: ReviewFile) => f.result !== null && (f.result.must > 0 || f.result.verdict === 'changes-required' || f.result.verdict === 'blocked');
  const rejected = atSha.find(rejects);
  if (rejected) return { ok: false, why: `review ${rejected.record.id} of ${o.task} at ${short} says ${rejected.result!.verdict} with ${rejected.result!.must} MUST: the person decides on this pull request.` };
  const gates = atSha.filter((f) => notAGate(f) === null);
  if (gates.length === 0) {
    const other = ofTask.length > 0 && atSha.length === 0 ? ` Its reviews looked at other commits (${[...new Set(ofTask.map((f) => (f.record.target.kind === 'ref' ? f.record.target.head.slice(0, 12) : f.record.target.label)))].join(', ')}): the pull request changed since, so it needs a gate again.` : '';
    const notGates = atSha.map((f) => ` Review ${f.record.id} is no gate: ${notAGate(f)}.`).join('');
    return { ok: false, why: `no milestone gate review of ${o.task} looked at the pull request's head commit ${short}: the orchestrator runs bulbboard review <branch> --repo <repo> --task ${o.task} on that commit first.${other}${notGates}` };
  }
  const reviews: GateReview[] = [];
  for (const f of gates) {
    if (f.result === null) return { ok: false, why: `review ${f.record.id} of ${o.task} at ${short} has no result yet${f.resultProblem ? ` (${f.resultProblem})` : ''}: wait until it is done.` };
    const { verdict, must, should } = f.result;
    reviews.push({ review: f.record.id, verdict, must, should });
  }
  return { ok: true, reviews };
}

export interface AutoMergeDeps {
  run: Runner;
  /** The setting, read now. */
  on: () => boolean;
  /** Every review, with its result. */
  reviews: () => Promise<ReviewFile[]>;
  /** auto-merge.jsonl. */
  logFile: string;
  /** server.log. */
  say?: (message: string) => void;
  now?: () => number;
}

export interface EnableInput {
  /** owner/name on github.com: origin of the repo. */
  repo: string;
  /** The repo's folder, which the gate's reviews name. */
  repoPath: string;
  pr: number;
  task: string;
  by: Extract<LogBy, 'orchestrator' | 'page'>;
}

const said = (r: { stdout: string; stderr: string; spawnError: string | null; timedOut: boolean }) =>
  (r.spawnError ?? (r.timedOut ? 'timed out' : `${r.stderr.trim() || r.stdout.trim()}`)).replace(/\s+/g, ' ').slice(0, MAX_SAID) || 'no output';

/** The fields of `gh pr view` the checks read. */
interface Viewed {
  number: number;
  url: string;
  state: string;
  isDraft: boolean;
  author: { login: string } | null;
  headRefName: string;
  headRefOid: string;
  headRepositoryOwner: { login: string } | null;
  isCrossRepository: boolean;
  baseRefName: string;
  changedFiles: number;
  mergeStateStatus: string;
  autoMergeRequest: unknown;
}

export const VIEW_FIELDS = 'number,url,state,isDraft,author,headRefName,headRefOid,headRepositoryOwner,isCrossRepository,baseRefName,changedFiles,mergeStateStatus,autoMergeRequest';

function viewed(stdout: string): Viewed | null {
  try {
    const v = JSON.parse(stdout) as Viewed;
    return typeof v.number === 'number' && typeof v.url === 'string' && typeof v.state === 'string' && typeof v.headRefOid === 'string' && typeof v.changedFiles === 'number' ? v : null;
  } catch {
    return null;
  }
}

const refused = (message: string): ActionResult => ({ ok: false, code: 'forbidden', message: `Auto-merge not turned on: ${message}` });
const failedWith = (message: string): ActionResult => ({ ok: false, code: 'failed', message });

/** Turns auto-merge on for one pull request when every check passes; on one Bulbboard already turned it on for, brings it up to date with its base branch. */
export async function enableAutoMerge(input: EnableInput, deps: AutoMergeDeps): Promise<ActionResult> {
  const now = deps.now ?? Date.now;
  const say = deps.say ?? (() => {});
  if (!deps.on()) return refused('Merge pull requests when CI is green is off (Settings, Sessions Bulbboard starts). The person merges it.');
  const repoArg = `--repo=github.com/${input.repo}`;
  const gh = (args: string[]) => deps.run('gh', args, { timeoutMs: GH_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: '1' } });
  const notReady = await ghAdvice(deps.run);
  if (notReady !== null) return refused(notReady);

  const view = async () => {
    const r = await gh(['pr', 'view', String(input.pr), repoArg, `--json=${VIEW_FIELDS}`]);
    return r.code === 0 ? (viewed(r.stdout) ?? `gh pr view answered something else: ${said(r)}`) : `gh pr view failed: ${said(r)}`;
  };
  const pr = await view();
  if (typeof pr === 'string') return failedWith(pr);
  const name = `${input.repo}#${pr.number}`;
  // What Bulbboard last wrote of this pull request.
  const mine = (await readLog(deps.logFile)).filter((l) => l.repo.toLowerCase() === input.repo.toLowerCase() && l.pr === pr.number).at(-1);

  const line =(event: LogLine['event'], sha: string | null, extra: Partial<LogLine> = {}): LogLine => ({
    at: now(),
    event,
    repo: input.repo,
    pr: pr.number,
    url: pr.url,
    sha,
    task: input.task,
    gate: null,
    by: input.by,
    why: null,
    ...extra,
  });
  // Merged or closed: nothing to turn on, and one Bulbboard turned it on for is off now in the log too.
  if (pr.state !== 'OPEN') {
    if (mine && mine.event !== 'disabled') await appendLog(deps.logFile, line('disabled', pr.headRefOid, { why: `it was ${pr.state.toLowerCase()}` }));
    return refused(`${name} is ${pr.state.toLowerCase()}.`);
  }
  /**
   * Brings a pull request that fell behind its base branch up to date: GitHub merges the base into it. Auto-merge stays
   * bound to the head it was turned on at, so the command runs again once the new head is there and binds it anew.
   */
  const update = async (state: string, sha: string): Promise<string> => {
    if (state !== 'BEHIND') return '';
    // GitHub's own update, and only of the head read here: one that moved meanwhile is not updated.
    const r = await gh(['api', '-X', 'PUT', `repos/${input.repo}/pulls/${pr.number}/update-branch`, '-f', `expected_head_sha=${sha}`]);
    if (r.code !== 0) return ` It is behind ${pr.baseRefName}, and GitHub's update-branch failed: ${said(r)}. Run the command again later.`;
    await appendLog(deps.logFile, line('updated', sha, { why: `merged ${pr.baseRefName} into the pull request` }));
    say(`auto-merge: brought ${name} up to date with ${pr.baseRefName}`);
    return ` It was behind ${pr.baseRefName}: GitHub merges ${pr.baseRefName} into it, a new head. Run the command again once that head is there, so auto-merge binds to it.`;
  };
  /** The status checks the base branch requires, from its rulesets and its branch protection; null when GitHub could not be asked. */
  const requiredChecks = async (): Promise<number | null> => {
    const rules = await gh(['api', `repos/${input.repo}/rules/branches/${pr.baseRefName}`, '--jq', '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks | length] | add // 0']);
    const branch = await gh(['api', `repos/${input.repo}/branches/${pr.baseRefName}`, '--jq', '[(.protection.required_status_checks.contexts // [])[], (.protection.required_status_checks.checks // [])[]] | length']);
    const count = (r: typeof rules) => (r.code === 0 && /^\d+$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : null);
    const [a, b] = [count(rules), count(branch)];
    return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
  };
  /** Turns auto-merge on bound to `sha`: GitHub merges that head only (gh's --match-head-commit, GraphQL's expectedHeadOid). */
  const turnOn = (sha: string) => gh(['pr', 'merge', String(pr.number), repoArg, '--auto', '--merge', `--match-head-commit=${sha}`]);

  /** Whether `sha` is a commit of the base branch: the base branch's tip is it or comes after it (GitHub's compare). */
  const onBase = async (sha: string): Promise<boolean> => {
    if (!SHA.test(sha)) return false;
    const r = await gh(['api', `repos/${input.repo}/compare/${sha}...${pr.baseRefName}`, '--jq', '.status']);
    return r.code === 0 && (r.stdout.trim() === 'ahead' || r.stdout.trim() === 'identical');
  };
  /**
   * Every file of a commit, from its whole git tree: path → mode, type and object (a blob, a link, a submodule), folders
   * left out; null when it cannot be read whole (GitHub cut the tree short, or gh failed).
   */
  const filesOf = async (commit: string): Promise<Map<string, string> | null> => {
    const t = await gh(['api', `repos/${input.repo}/commits/${commit}`, '--jq', '.commit.tree.sha']);
    const tree = t.stdout.trim();
    if (t.code !== 0 || !SHA.test(tree)) return null;
    const r = await gh(['api', `repos/${input.repo}/git/trees/${tree}?recursive=1`, '--jq', '{truncated: .truncated, tree: [.tree[] | [.path, .mode, .type, .sha]]} | @json']);
    if (r.code !== 0) return null;
    try {
      const v = JSON.parse(r.stdout) as { truncated?: unknown; tree?: unknown };
      if (v.truncated !== false || !Array.isArray(v.tree)) return null;
      const out = new Map<string, string>();
      for (const entry of v.tree as unknown[]) {
        if (!Array.isArray(entry) || entry.length !== 4 || entry.some((x) => typeof x !== 'string')) return null;
        const [p, mode, type, object] = entry as string[];
        if (type !== 'tree') out.set(p!, `${mode} ${type} ${object}`);
      }
      return out;
    } catch {
      return null;
    }
  };
  /**
   * Whether `sha` is a merge of the base branch into `before` that brings nothing of its own, as update-branch makes:
   * first parent `before`, second a commit of the base, and every file whose entry differs from `before` (added,
   * removed, renamed, its content or its mode changed) is exactly that file of the base commit, or absent from both.
   * Proved by the whole trees, not by who signed it: a merge with one more change, or a file both sides changed,
   * fails, and counts as a push no gate saw.
   */
  const baseMergeOf = async (sha: string, before: string): Promise<boolean> => {
    if (!SHA.test(sha) || !SHA.test(before)) return false;
    const r = await gh(['api', `repos/${input.repo}/commits/${sha}`, '--jq', '[.parents[].sha] | @json']);
    if (r.code !== 0) return false;
    let parents: unknown;
    try {
      parents = JSON.parse(r.stdout);
    } catch {
      return false;
    }
    if (!Array.isArray(parents) || parents.length !== 2 || parents[0] !== before || typeof parents[1] !== 'string' || !SHA.test(parents[1])) return false;
    if (!(await onBase(parents[1]))) return false;
    // Where the two sides parted: the merge base of the head and the base commit.
    const mb = await gh(['api', `repos/${input.repo}/compare/${before}...${parents[1]}`, '--jq', '.merge_base_commit.sha']);
    const forkedAt = mb.stdout.trim();
    if (mb.code !== 0 || !SHA.test(forkedAt)) return false;
    const [merged, head, base, fork] = [await filesOf(sha), await filesOf(before), await filesOf(parents[1]), await filesOf(forkedAt)];
    if (merged === null || head === null || base === null || fork === null) return false;
    // Each file as a clean merge has it: the base's where only the base changed it, the head's where only the head did;
    // one both sides changed is no clean merge, and fails.
    const paths = new Set([...merged.keys(), ...head.keys(), ...base.keys(), ...fork.keys()]);
    return [...paths].every((p) => {
      const [h, b, o] = [head.get(p), base.get(p), fork.get(p)];
      const want = h === o ? b : b === o || b === h ? h : null;
      return want !== null && merged.get(p) === want;
    });
  };

  // Already turned on by Bulbboard and still on at GitHub: only keep it from waiting behind its base branch. Its head must be
  // the commit Bulbboard last wrote down, or GitHub's merge of the base into that one, to which auto-merge is bound anew;
  // anything else is a push no gate saw.
  if (mine && mine.event !== 'disabled' && pr.autoMergeRequest) {
    const known = mine.sha ?? '';
    if (pr.headRefOid !== known) {
      if (!(await baseMergeOf(pr.headRefOid, known))) {
        const why = `its head ${pr.headRefOid.slice(0, 12)} is neither the commit Bulbboard turned it on at (${known.slice(0, 12)}) nor GitHub's merge of ${pr.baseRefName} into it`;
        const off = await gh(['pr', 'merge', String(pr.number), repoArg, '--disable-auto']);
        if (off.code === 0) await appendLog(deps.logFile, line('disabled', pr.headRefOid, { why }));
        say(`auto-merge: ${name}: ${why}; ${off.code === 0 ? 'turned off' : `turning it off failed: ${said(off)}`}`);
        return off.code === 0 ? refused(`${why}, so it was turned off: the new commits need a gate.`) : failedWith(`${why}, and gh pr merge --disable-auto failed: ${said(off)}. Turn auto-merge off on ${pr.url} by hand.`);
      }
      // Bound anew to this head: off, then on with it. When it does not go on again, it stays off, the safe side.
      const off = await gh(['pr', 'merge', String(pr.number), repoArg, '--disable-auto']);
      const on = off.code === 0 ? await turnOn(pr.headRefOid) : off;
      if (on.code !== 0) {
        const why = `binding auto-merge to GitHub's merge of ${pr.baseRefName} (${pr.headRefOid.slice(0, 12)}) failed: ${said(on)}`;
        if (off.code === 0) await appendLog(deps.logFile, line('disabled', pr.headRefOid, { why }));
        say(`auto-merge: ${name}: ${why}`);
        return failedWith(`${name}: ${why}. ${off.code === 0 ? 'Auto-merge is off; run the command again.' : `Turn auto-merge off on ${pr.url} by hand.`}`);
      }
      await appendLog(deps.logFile, line('updated', pr.headRefOid, { why: `GitHub merged ${pr.baseRefName} into ${known.slice(0, 12)}; auto-merge bound to it` }));
    }
    const behind = await update(pr.mergeStateStatus, pr.headRefOid);
    return { ok: true, message: `Auto-merge is already on for ${name}: ${pr.url}.${behind || ` It is not behind ${pr.baseRefName}.`}` };
  }

  // The owner's own: its author is the account gh is logged in as, and its head branch is in this repo.
  const me = await gh(['api', 'user', '--jq', '.login']);
  if (me.code !== 0 || me.stdout.trim() === '') return failedWith(`gh api user failed: ${said(me)}`);
  const login = me.stdout.trim();
  const owner = input.repo.split('/')[0]!.toLowerCase();
  if (pr.isDraft) return refused(`${name} is a draft.`);
  if (pr.isCrossRepository || pr.headRepositoryOwner?.login.toLowerCase() !== owner) return refused(`${name} comes from a fork (${pr.headRepositoryOwner?.login ?? 'unknown'}), not from a branch of ${input.repo}.`);
  if (pr.author?.login.toLowerCase() !== login.toLowerCase()) return refused(`${name} was opened by ${pr.author?.login ?? 'someone unknown'}, not by ${login}, the account gh is logged in as.`);

  // Every file it changes, from GitHub's own list, page by page; renames also by the name they leave.
  const files = await gh(['api', '--paginate', `repos/${input.repo}/pulls/${pr.number}/files`, '--jq', '.[] | [.filename, .previous_filename] | @json']);
  if (files.code !== 0) return failedWith(`gh api of the files of ${name} failed: ${said(files)}`);
  const listed: Array<[string, string | null]> = [];
  for (const text of files.stdout.split('\n')) {
    if (text.trim() === '') continue;
    try {
      const [file, before] = JSON.parse(text) as [unknown, unknown];
      if (typeof file !== 'string') throw new Error('no name');
      listed.push([file, typeof before === 'string' ? before : null]);
    } catch {
      return failedWith(`gh api listed the files of ${name} in a form Bulbboard does not read: ${text.slice(0, 120)}`);
    }
  }
  if (listed.length !== pr.changedFiles) return refused(`GitHub lists ${listed.length} of the ${pr.changedFiles} files ${name} changes, so not every file could be checked.`);
  const hits = listed.flatMap(([file, before]) => [file, ...(before === null ? [] : [before])]).flatMap((f) => (protectedRule(f) === null ? [] : [`${f} (${protectedRule(f)})`]));
  if (hits.length > 0) return refused(`${name} changes ${hits.slice(0, 5).join(', ')}${hits.length > 5 ? ` and ${hits.length - 5} more` : ''}: a change there is the person's to merge.`);

  // The milestone gate looked at exactly this commit.
  const reviewed = await deps.reviews();
  const gate = gateOf(reviewed, { task: input.task, repoPath: input.repoPath, sha: pr.headRefOid });
  if (!gate.ok) return refused(gate.why);
  // ...and saw all of it: what each review compared the head against is a commit of the base branch, so no review of
  // the last commit alone (`--base HEAD~1`) stands for the pull request.
  for (const g of gate.reviews) {
    const target = reviewed.find((f) => f.record.id === g.review)!.record.target;
    const base = target.kind === 'ref' ? target.base : '';
    if (!(await onBase(base))) return refused(`review ${g.review} compared the pull request's head with ${base.slice(0, 12) || 'nothing'}, which is not a commit of ${pr.baseRefName}, so it did not see the whole pull request: run the gate against ${pr.baseRefName}.`);
  }

  // "When CI is green" holds only where the base branch requires a status check: without one GitHub merges at once.
  const checks = await requiredChecks();
  if (checks === null) return failedWith(`GitHub's rules of ${pr.baseRefName} could not be read, so it is not known that ${pr.baseRefName} requires a status check.`);
  if (checks === 0) return refused(`${pr.baseRefName} of ${input.repo} requires no status check, so GitHub would merge it without CI: a ruleset or branch protection with a required check comes first (the person's step).`);

  const on = await turnOn(pr.headRefOid);
  if (on.code !== 0) return failedWith(`gh pr merge --auto of ${name} failed: ${said(on)}. If it says auto-merge is not allowed, the repo needs Allow auto-merge in its settings on GitHub (the person's step).`);
  await appendLog(deps.logFile, line('enabled', pr.headRefOid, { gate: gate.reviews }));
  const gateWords = gate.reviews.map((g) => `${g.review} ${g.verdict}`).join(', ');
  say(`auto-merge: turned on for ${name} at ${pr.headRefOid} (${input.task}, gate ${gateWords})`);

  // The head commit read once more: a push between the checks and the enable would merge what no gate saw.
  const after = await view();
  if (typeof after === 'string') return failedWith(`Auto-merge is on for ${name}, but reading it again failed (${after}). Check its head commit is ${pr.headRefOid}.`);
  if (after.state === 'MERGED') {
    // Merged at once: GitHub found nothing to wait for. Said as that, with the commit it merged.
    await appendLog(deps.logFile, line('disabled', after.headRefOid, { why: 'it was merged' }));
    if (after.headRefOid !== pr.headRefOid) {
      say(`auto-merge: ${name} was merged at ${after.headRefOid}, not at ${pr.headRefOid}, the commit its gate saw`);
      return failedWith(`${name} was merged at once at ${after.headRefOid.slice(0, 12)}, not at ${pr.headRefOid.slice(0, 12)}, the commit its gate saw: look at what merged. ${pr.url}`);
    }
    return { ok: true, message: `${name} was merged at once at ${pr.headRefOid.slice(0, 12)}, the commit its gate saw: GitHub had nothing left to wait for. ${pr.url}` };
  }
  if (after.headRefOid !== pr.headRefOid) {
    const off = await gh(['pr', 'merge', String(pr.number), repoArg, '--disable-auto']);
    const why = `its head moved from ${pr.headRefOid.slice(0, 12)} to ${after.headRefOid.slice(0, 12)} while auto-merge was turned on`;
    if (off.code === 0) await appendLog(deps.logFile, line('disabled', after.headRefOid, { why }));
    say(`auto-merge: ${name}: ${why}; ${off.code === 0 ? 'turned off again' : `turning it off failed: ${said(off)}`}`);
    return off.code === 0 ? refused(`${why}, so it was turned off again: the new commit needs a gate.`) : failedWith(`${why}, and gh pr merge --disable-auto failed: ${said(off)}. Turn auto-merge off on ${pr.url} by hand.`);
  }
  const behind = await update(after.mergeStateStatus, after.headRefOid);
  return { ok: true, message: `Auto-merge is on for ${name} at ${pr.headRefOid.slice(0, 12)} (gate: ${gateWords}): GitHub merges it once its required checks pass. ${pr.url}${behind}` };
}

/** What disableAll did, in one sentence for Settings and server.log; null when there was nothing to turn off. */
export function disabledWords(r: { disabled: string[]; failed: string[] }): string | null {
  const n = (k: number) => `${k} pull request${k === 1 ? '' : 's'}`;
  const done = r.disabled.length > 0 ? `Auto-merge is off again on ${n(r.disabled.length)}.` : '';
  const left = r.failed.length > 0 ? `Turning it off failed on ${r.failed.join(', ')}: turn it off there by hand.` : '';
  return [done, left].filter((s) => s).join(' ') || null;
}

/**
 * Turns auto-merge off on every pull request the log holds as turned on by Bulbboard. One that is merged or closed
 * already is marked so; one gh could not turn off stays in the log, and its address is in `failed`.
 */
export async function disableAll(deps: Pick<AutoMergeDeps, 'run' | 'logFile' | 'say' | 'now'>, by: Extract<LogBy, 'setting' | 'start'>): Promise<{ disabled: string[]; failed: string[] }> {
  const now = deps.now ?? Date.now;
  const say = deps.say ?? (() => {});
  const gh = (args: string[]) => deps.run('gh', args, { timeoutMs: GH_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: '1' } });
  const why = by === 'setting' ? 'Merge pull requests when CI is green was turned off' : 'Merge pull requests when CI is green is off at the start';
  const disabled: string[] = [];
  const failed: string[] = [];
  for (const l of stillEnabled(await readLog(deps.logFile))) {
    const repoArg = `--repo=github.com/${l.repo}`;
    const off = await gh(['pr', 'merge', String(l.pr), repoArg, '--disable-auto']);
    let note = why;
    if (off.code !== 0) {
      // A pull request merged or closed since has nothing to turn off.
      const state = await gh(['pr', 'view', String(l.pr), repoArg, '--json=state', '--jq', '.state']);
      const s = state.code === 0 ? state.stdout.trim() : '';
      if (s !== 'MERGED' && s !== 'CLOSED') {
        failed.push(l.url);
        say(`auto-merge: turning it off on ${l.repo}#${l.pr} failed: ${said(off)}`);
        continue;
      }
      note = `${why}; it was ${s.toLowerCase()} already`;
    }
    await appendLog(deps.logFile, { at: now(), event: 'disabled', repo: l.repo, pr: l.pr, url: l.url, sha: null, task: l.task, gate: null, by, why: note });
    say(`auto-merge: turned off on ${l.repo}#${l.pr}: ${note}`);
    disabled.push(l.url);
  }
  return { disabled, failed };
}
