// A worker moves no branch but its own. The shell hook (src/outwardCommand.ts) hands each git command that may
// change a branch (refs/heads/*) here: reset, update-ref, branch -f/-D/-M, rebase, cherry-pick, revert, commit,
// checkout -B, switch -C, worktree add -B, a fetch into a local branch. Git runs only for those, and only once, to
// learn the default branch, so the check stays inside the hook's budget. The rule is on the effect, not the words:
// any branch other than the worker's own is refused back to the worker, and nobody is asked.
//
// - The worker's own branch is the one Bulbboard recorded for it (worker-kinds.json, src/workerKinds.ts): the branch
//   of the linked worktree the server first saw the session work in, which the start record makes one the repo did not
//   have when the worker started. Until it is recorded, every branch move is refused (making a new branch is none).
// - The default branch follows sync-main's rule (src/syncMain.ts): what origin/HEAD names, else the one local branch
//   of main and master. When it cannot be told, every branch move in that repo is refused; the own branch is never
//   the default branch, main or master, so moving origin/HEAD cannot make the default branch the worker's.
// - Held: the repo of the worker's own branch, the repo of the worktree it works in, and every repo Bulbboard knows
//   (known-repos.json, written by the server from its repo list), where the worker has no branch of its own. A
//   scratch repo the worker made elsewhere is not held.
// - The branches' files themselves (refs/heads, packed-refs, HEAD of the common git folder) are protected places
//   (src/workerSettings.ts), so a write to them with the shell or the Edit tool is refused too.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { gitTreeAt } from './gitTree.ts';

/** A word of the command as the shell check read it. */
export interface RefWord {
  text: string;
  dynamic: boolean;
}

/** What a git command changes among the branches: the one checked out, the ones it names, or what it cannot tell. */
export interface RefTargets {
  current: boolean;
  named: string[];
  unknown: string | null;
}

/** Branch-moving commands and the options of each that take the next word as their value. */
const VALUED: Record<string, string[]> = {
  rebase: ['--onto', '-s', '--strategy', '-X', '--strategy-option', '-x', '--exec'],
  branch: ['-u', '--set-upstream-to', '--contains', '--no-contains', '--merged', '--no-merged', '--points-at', '--sort', '--format'],
  'update-ref': ['-m'],
  'symbolic-ref': ['-m'],
  fetch: ['--depth', '--deepen', '--shallow-since', '--shallow-exclude', '--upload-pack', '-j', '--jobs', '--refmap', '-o', '--server-option', '--negotiation-tip'],
};
/** Commands that move the branch checked out where they run. */
const MOVE_CURRENT = new Set(['commit', 'cherry-pick', 'revert', 'am', 'reset', 'merge', 'pull', 'subtree']);

/** The words that are not options, past the values of the options in `valued`; every word after `--` is one (`branch -D -- main`). */
function positionals(words: readonly RefWord[], valued: readonly string[]): RefWord[] {
  const out: RefWord[] = [];
  let options = true;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (options && w.text === '--') {
      options = false;
      continue;
    }
    if (options && w.text.startsWith('-') && !w.dynamic) {
      if (valued.includes(w.text)) i++;
      continue;
    }
    out.push(w);
  }
  return out;
}

/** The value after an option (`-B name`, `-Bname`, `--force-create=name`); undefined when the option is not there. */
function valueOf(words: readonly RefWord[], short: string[], long: string[]): RefWord | undefined {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (short.includes(w.text) || long.includes(w.text)) return words[i + 1] ?? { text: '', dynamic: true };
    for (const s of short) if (w.text.startsWith(s) && w.text.length > s.length && !w.text.startsWith('--')) return { text: w.text.slice(s.length), dynamic: w.dynamic };
    for (const l of long) if (w.text.startsWith(`${l}=`)) return { text: w.text.slice(l.length + 1), dynamic: w.dynamic };
  }
  return undefined;
}

const has = (words: readonly RefWord[], ...names: string[]) => words.some((w) => names.includes(w.text));

/**
 * What a git command changes among the branches, from its words after the subcommand; null when it moves none. A
 * branch named by a word only known when it runs cannot be told: `unknown` says so.
 */
export function refTargets(verb: string, words: readonly RefWord[]): RefTargets | null {
  const named: string[] = [];
  let current = false;
  let unknown: string | null = null;
  /** A branch the command names; `refs` for update-ref and symbolic-ref, which take full ref names. */
  const name = (w: RefWord | undefined, refs = false) => {
    if (!w) return;
    if (w.dynamic) {
      unknown ??= `git ${verb} of a branch only known when it runs`;
      return;
    }
    const text = w.text.replace(/^\+/, '');
    if (text === 'HEAD') current = true;
    else if (text.startsWith('refs/heads/')) named.push(text.slice('refs/heads/'.length));
    else if (!refs && !text.startsWith('refs/') && text !== '') named.push(text);
  };
  const valued = VALUED[verb] ?? [];
  const pos = positionals(words, valued);
  if (verb === 'rebase') {
    if (words.some((w) => w.text === '--update-refs')) unknown = 'git rebase --update-refs, which moves other branches too';
    else if (has(words, '--continue', '--abort', '--skip', '--quit', '--edit-todo')) current = true;
    else if (pos.length >= 2) name(pos[1]);
    else current = true;
  } else if (MOVE_CURRENT.has(verb)) {
    current = true;
    if (verb === 'subtree') name(valueOf(words, ['-b'], ['--branch']));
  } else if (verb === 'branch') {
    const flag = (...names: string[]) => words.some((w) => names.includes(w.text) || (/^-[a-zA-Z]+$/.test(w.text) && names.some((n) => n.length === 2 && w.text.includes(n[1]!))));
    if (flag('-d', '-D', '--delete')) pos.forEach((w) => name(w));
    else if (flag('-m', '-M', '--move')) {
      if (pos.length === 1) (current = true), name(pos[0]);
      else pos.slice(0, 2).forEach((w) => name(w));
    } else if (flag('-c', '-C', '--copy')) name(pos.length === 1 ? pos[0] : pos[1]);
    else if (flag('-f', '--force')) name(pos[0]);
  } else if (verb === 'checkout' || verb === 'switch') {
    name(verb === 'checkout' ? valueOf(words, ['-B'], []) : valueOf(words, ['-C'], ['--force-create']));
  } else if (verb === 'worktree') {
    if (pos[0]?.text === 'add') name(valueOf(words, ['-B'], []));
  } else if (verb === 'update-ref') {
    if (has(words, '--stdin')) unknown = 'git update-ref --stdin, whose refs come from its input';
    else name(pos[0], true);
  } else if (verb === 'symbolic-ref') {
    // `symbolic-ref HEAD <ref>` changes which branch is checked out, which moves none; a branch made a link to another does.
    if (pos.length >= 2 || has(words, '-d', '--delete')) name(pos[0], true);
  } else if (verb === 'fetch') {
    // A refspec with a local side (`main:main`, `+x:refs/heads/x`) moves that branch; `refs/remotes/...` does not.
    for (const w of pos.slice(1)) {
      if (w.dynamic) name(w);
      else if (w.text.includes(':')) name({ text: w.text.slice(w.text.indexOf(':') + 1), dynamic: false });
    }
  } else if (verb === 'filter-branch' || verb === 'replay') {
    unknown = `git ${verb}, which may rewrite any branch`;
  } else return null;
  if (!current && named.length === 0 && unknown === null) return null;
  return { current, named, unknown };
}

/** What the decision needs to know, gathered by refFacts. */
export interface RefFacts {
  /** The common git folder of the repo the command runs on; null outside a repo. */
  common: string | null;
  /** The branch checked out where it runs; null when detached. */
  head: string | null;
  /**
   * The worker's own branch and the repo it is in; branch null when that repo is known and the branch is not. Null when
   * neither is. `others`: the repo of the worktree the session works in now, when it is not the repo of its own branch:
   * held too, with no branch of the worker's in it.
   */
  own: { branch: string | null; common: string; others?: string[]; waiting?: boolean } | null;
  /** Whether the repo the command runs on is one Bulbboard knows (known-repos.json). */
  known?: boolean;
  /** origin/HEAD's branch; null without one. */
  defaultBranch: string | null;
  /** Which of main and master are local branches. */
  localMains: string[];
  /** Why git could not tell the default branch; null when it could. */
  gitProblem: string | null;
}

/** sync-main's rule: origin/HEAD, else the one local branch of main and master; null when it cannot be told. */
export function defaultOf(facts: Pick<RefFacts, 'defaultBranch' | 'localMains'>): string | null {
  return facts.defaultBranch ?? (facts.localMains.length === 1 ? facts.localMains[0]! : null);
}

/**
 * Whether two branch names may be one branch. Compared without case: on a file system that does not tell cases apart
 * (a Mac's, Windows'), a loose ref refs/heads/Main is the file git reads for main when main is packed. Names that differ
 * only in case are then held as one, everywhere, the safe way.
 */
export const sameBranch = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a branch name is plain ASCII: only such a name is ever a worker's own, so no file system can fold it into
 * another branch (Unicode case folding and normal forms differ between them).
 */
export const plainBranch = (name: string): boolean => /^[\x21-\x7e]+$/.test(name);

/** Why the command is refused (a reason for the worker), or null when it moves only the worker's own branch, or none. */
export function refDecision(targets: RefTargets, facts: RefFacts): string | null {
  if (facts.common === null) return null;
  const elsewhere = facts.own !== null && facts.own.common !== facts.common;
  if (elsewhere && !facts.own!.others?.includes(facts.common) && !facts.known) return null;
  if (targets.unknown) return `${targets.unknown}: a worker moves no branch but its own`;
  const moved = [...(targets.current && facts.head !== null ? [facts.head] : []), ...targets.named];
  if (moved.length === 0) return null;
  if (facts.own === null) return `a move of branch ${moved[0]}, and Bulbboard cannot tell this session's own branch (work in your own worktree)`;
  if (elsewhere) return `a move of branch ${moved[0]} in ${facts.common}, a repo where this worker has no branch of its own`;
  if (facts.own.waiting) {
    return `a move of branch ${moved[0]}, and Bulbboard has not recorded this worker's own branch yet: it does a few seconds after the worker works in a linked worktree of a branch the repo did not have when the worker started (make your own branch in your own worktree, then run it again)`;
  }
  if (facts.gitProblem) return `a move of branch ${moved[0]}, and git could not tell the default branch (${facts.gitProblem})`;
  const base = defaultOf(facts);
  if (base === null) return `a move of branch ${moved[0]}, and the default branch is unknown (origin/HEAD is missing and there is not exactly one of main and master)`;
  const own = elsewhere ? null : facts.own.branch;
  if (own === null || !plainBranch(own) || [base, 'main', 'master'].some((b) => sameBranch(own, b))) return `a move of branch ${moved[0]}, and this session has no branch of its own (work in your own worktree)`;
  const other = moved.find((b) => b !== own);
  return other === undefined ? null : `a move of branch ${other}, which is not this worker's own branch ${own}`;
}

/** What the hook reads the worker's own branch from. */
export interface OwnInputs {
  /** worker-kinds.json in Bulbboard's data folder. */
  kindsFile: string;
  /** The hook input's session_id, and the short id of the job folder (CLAUDE_JOB_DIR). */
  sessionId: string | null;
  jobId: string | null;
  /** The folder Claude Code names as the session's (`cwd` of ~/.claude/sessions/<pid>.json); null when unknown. */
  sessionCwd: string | null;
}

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

/**
 * The worker's own branch, as Bulbboard recorded it. Not recorded yet: none, and `waiting` (every move is refused until
 * it is). No record of the session at all: none.
 */
export function ownBranch(inputs: OwnInputs): RefFacts['own'] {
  let entries: unknown = null;
  try {
    entries = JSON.parse(readText(inputs.kindsFile) ?? 'null');
  } catch {
    // Unreadable: no record, so no branch of its own.
  }
  const tree = inputs.sessionCwd ? gitTreeAt(inputs.sessionCwd) : null;
  type Recorded = { id: string; sessionId: string | null; branch?: unknown; common?: unknown; repoAtStart?: unknown };
  const list = Array.isArray(entries) ? entries.filter((e): e is Recorded => typeof e === 'object' && e !== null && typeof (e as { id?: unknown }).id === 'string') : [];
  const entry = list.find((e) => inputs.sessionId !== null && e.sessionId === inputs.sessionId) ?? list.find((e) => inputs.jobId !== null && e.id === inputs.jobId);
  if (entry && typeof entry.branch === 'string' && typeof entry.common === 'string') {
    return { branch: entry.branch, common: entry.common, ...(tree && tree.common !== entry.common ? { others: [tree.common] } : {}) };
  }
  if (entry && typeof entry.repoAtStart === 'string') {
    const common = tree?.common ?? entry.repoAtStart;
    return common === '' ? null : { branch: null, common, waiting: true };
  }
  // No record of its start (or none at all): no branch of its own, so every move in its repo is refused.
  return tree ? { branch: null, common: tree.common } : null;
}

/** The file in Bulbboard's data folder where the server keeps the common git folders of the repos it knows. */
export const KNOWN_REPOS_FILE = 'known-repos.json';

/** The common git folders of the repos Bulbboard knows, as the server keeps them in `file`; none when it cannot be read. */
export function knownRepos(file: string): string[] {
  try {
    const list: unknown = JSON.parse(readText(file) ?? 'null');
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** How long git may take to tell the default branch: well inside the hook's budget. */
const GIT_MS = 1_500;

/** The facts of the repo `dir` is in, for a command that moves a branch; `known`: the repos Bulbboard knows. */
export function refFacts(dir: string, own: RefFacts['own'], deadline: number, known: readonly string[] = []): RefFacts {
  const tree = gitTreeAt(dir);
  const blank = { defaultBranch: null, localMains: [], gitProblem: null };
  if (!tree) return { common: null, head: null, own, ...blank };
  const facts = { common: tree.common, head: tree.branch, own, known: known.includes(tree.common) };
  if (own !== null && own.common !== tree.common) return { ...facts, ...blank };
  const timeout = Math.max(1, Math.min(GIT_MS, deadline - Date.now()));
  const r = spawnSync('git', ['for-each-ref', '--format=%(refname) %(symref)', 'refs/remotes/origin/HEAD', 'refs/heads/main', 'refs/heads/master'], { cwd: tree.top, timeout, encoding: 'utf8' });
  if (r.status !== 0) return { ...facts, ...blank, gitProblem: r.error ? r.error.message : `git for-each-ref: ${(r.stderr ?? '').trim().slice(0, 200) || `exit ${r.status}`}` };
  let defaultBranch: string | null = null;
  const localMains: string[] = [];
  for (const line of r.stdout.split('\n')) {
    const [ref, symref] = line.split(' ');
    if (ref === 'refs/remotes/origin/HEAD' && symref?.startsWith('refs/remotes/origin/')) defaultBranch = symref.slice('refs/remotes/origin/'.length) || null;
    if (ref === 'refs/heads/main' || ref === 'refs/heads/master') localMains.push(ref.slice('refs/heads/'.length));
  }
  return { ...facts, defaultBranch, localMains, gitProblem: null };
}
