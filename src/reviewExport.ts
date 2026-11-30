import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, copyFile, lstat, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GIT_NO_PROGRAMS_ENV, safeGitEnv } from './gitSafe.ts';
import { type Runner, describeFailure } from './run.ts';
import { childEnv } from './sessionEnv.ts';

/**
 * Puts what a review judges into a clean folder outside the repo: for a git change, the diff and the
 * tree after it (git archive); for a file or folder, a copy. Then takes out what the context level
 * leaves out, so the reviewer meets the work the way an outsider does.
 */

export const CONTEXTS = ['none', 'docs', 'full'] as const;
export type Context = (typeof CONTEXTS)[number];

/**
 * Instructions and memory for coding agents: Claude Code would read some of these as its own
 * instructions. Lower case, and compared in lower case: macOS disks ignore case, so `claude.md` opens
 * as `CLAUDE.md` and `.Claude/` as `.claude/`.
 */
const AGENT_FILES = new Set([
  'claude.md',
  'claude.local.md',
  'agents.md',
  'agent.md',
  'gemini.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  '.mcp.json',
  '.aider.conf.yml',
  'copilot-instructions.md',
]);
const AGENT_DIRS = new Set(['.claude', '.agents', '.planning', '.cursor', '.windsurf', '.clinerules', '.serena', '.continue', '.codex', '.gemini', '.kiro', '.roo']);
const AGENT_PATHS = ['.github/instructions/', '.github/prompts/', '.github/chatmodes/'];
/** The author's notes about the work: its history, plans and framing. */
const NOTE_FILES = /^(readme|contributing|changelog|changes|history|roadmap|todo|notes)(\.[\w.-]+)?$/i;
const NOTE_DIRS = new Set(['docs', 'doc', 'adr', 'decisions']);
/**
 * Files of secrets by their usual names, as git globs: never copied, whatever the level, and kept out
 * of change.diff. `.env.example` and the like stay in target/: they are documentation. A secret written
 * into ordinary code is not caught by any name (docs/review.md).
 */
export const SECRET_GLOBS = [
  '.env',
  '.env.*',
  '*.env',
  '.envrc',
  '.npmrc',
  '.netrc',
  '.pypirc',
  '.pgpass',
  '.my.cnf',
  '.git-credentials',
  '.htpasswd',
  '.dockercfg',
  'credentials',
  'credentials.json',
  'service-account*.json',
  'secrets.yml',
  'secrets.yaml',
  'kubeconfig',
  '*.kubeconfig',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.ppk',
  '*.keystore',
  '*.jks',
  '*.tfstate',
  '*.tfstate.backup',
];
const SECRET_FILE =
  /^(\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?|.+\.env|\.envrc|\.npmrc|\.netrc|\.pypirc|\.pgpass|\.my\.cnf|\.git-credentials|\.htpasswd|\.dockercfg|credentials(\.json)?|service-account.*\.json|secrets\.ya?ml|(.+\.)?kubeconfig|id_(rsa|dsa|ecdsa|ed25519)|.*\.(pem|key|p12|pfx|ppk|keystore|jks|tfstate|tfstate\.backup))$/i;
const JUNK = new Set(['.git', 'node_modules', '.ds_store']);

export type Kind = 'agent' | 'notes' | 'secret' | 'junk';

/** What a path inside the work is, for the context filter; null for ordinary content. Case does not matter. */
export function classify(rel: string): Kind | null {
  const parts = rel.toLowerCase().split('/').filter(Boolean);
  const name = parts.at(-1) ?? '';
  if (parts.some((p) => JUNK.has(p))) return 'junk';
  if (SECRET_FILE.test(name)) return 'secret';
  if (AGENT_FILES.has(name) || parts.some((p) => AGENT_DIRS.has(p)) || AGENT_PATHS.some((p) => `${parts.join('/')}/`.startsWith(p))) return 'agent';
  if (NOTE_FILES.test(name) || parts.slice(0, -1).some((p) => NOTE_DIRS.has(p)) || NOTE_DIRS.has(name)) return 'notes';
  return null;
}

/** Whether the context level keeps a path of this kind. Changed notes stay: they are the change. */
function keeps(kind: Kind | null, context: Context, changed: boolean): boolean {
  if (kind === 'junk' || kind === 'secret') return false;
  if (kind === 'agent') return context === 'full';
  if (kind === 'notes') return context !== 'none' || changed;
  return true;
}

/**
 * The name an agent file or folder is kept under, so it reads as data: Claude Code would load a
 * CLAUDE.md or a .claude folder it meets as instructions or skills. Null for a name that is safe as it is.
 */
export function dataName(name: string, isDirectory: boolean): string | null {
  const lower = name.toLowerCase();
  if (isDirectory) return AGENT_DIRS.has(lower) ? `${name}.data` : null;
  return AGENT_FILES.has(lower) ? `${name}.txt` : null;
}

export interface ExportResult {
  files: number;
  bytes: number;
  /**
   * Everything the copy did not take, each with its reason where it is not obvious: the context level or the
   * secret rule (folders as one entry), a file over the size limit, a file past the file or byte limit. A seat
   * reads this list, so a file missing from target/ is never mistaken for one the work does not have.
   */
  leftOut: string[];
  /** Agent files that are the subject themselves, saved with .txt added so they read as data. */
  renamed: string[];
  /** Git targets: files of the commit that git archive left out (export-ignore), put back from the commit. */
  restored: string[];
  /** Git targets: the export attributes the commit's .gitattributes uses (export-ignore, export-subst). */
  attributes: string[];
}

export interface ChangedFile {
  status: string;
  path: string;
  /** For a rename or copy, where it came from. */
  from: string | null;
}

export interface GitTarget {
  kind: 'ref';
  repo: string;
  mode: 'branch' | 'commit' | 'range';
  /** What the person named, for titles: "feature-x", "a1b2c3d", "main..feature-x". */
  label: string;
  base: string;
  baseLabel: string;
  head: string;
  headLabel: string;
  files: ChangedFile[];
  subjects: string[];
}

export interface PathTarget {
  kind: 'path';
  path: string;
  label: string;
  isFile: boolean;
}

/** git's empty tree: the base of a root commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
/** Refs as git accepts them, never starting with "-" so none is read as an option. */
const REF = /^(?!-)[\w./@^~{}:+-]{1,200}$/;

type Git = (args: string[]) => Promise<{ ok: boolean; out: string; error: string; truncated: boolean }>;

function gitIn(run: Runner, repo: string, timeoutMs: number): Git {
  // Read once per export: the repo's drivers, switched off with the rest (src/gitSafe.ts).
  let env: Promise<Record<string, string>> | null = null;
  return async (args) => {
    env ??= safeGitEnv(run, repo, timeoutMs);
    const result = await run('git', ['-C', repo, ...args], { timeoutMs, env: await env });
    return { ok: result.code === 0, out: result.stdout, error: describeFailure(`git ${args[0]}`, result, timeoutMs), truncated: result.truncated };
  };
}

/** The top of the repo `dir` is in, or null when it is in none. */
export async function repoTop(run: Runner, dir: string, timeoutMs: number): Promise<string | null> {
  const result = await run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { timeoutMs, env: { ...GIT_NO_PROGRAMS_ENV } });
  return result.code === 0 ? result.stdout.trim() || null : null;
}

async function defaultBase(git: Git): Promise<string | null> {
  const origin = await git(['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  if (origin.ok && origin.out.trim()) return origin.out.trim().replace(/^refs\/remotes\//, '');
  for (const name of ['main', 'master']) if ((await git(['rev-parse', '--verify', '-q', `refs/heads/${name}`])).ok) return name;
  return null;
}

async function commit(git: Git, ref: string): Promise<string | null> {
  const result = await git(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  return result.ok ? result.out.trim() : null;
}

/**
 * What a ref names: a branch (compared with its merge base on the base branch), a commit (with its
 * parent), or a range a..b / a...b. No ref is the current branch.
 */
export async function resolveGitTarget(
  run: Runner,
  repo: string,
  input: { ref: string | null; base: string | null },
  timeoutMs: number,
): Promise<GitTarget | { error: string }> {
  for (const value of [input.ref, input.base]) {
    if (value !== null && !REF.test(value)) return { error: `"${value}" is not a branch, commit or range git accepts.` };
  }
  const git = gitIn(run, repo, timeoutMs);
  let ref = input.ref;
  if (ref === null) {
    const current = await git(['symbolic-ref', '--short', '-q', 'HEAD']);
    ref = current.ok && current.out.trim() ? current.out.trim() : 'HEAD';
  }

  let mode: GitTarget['mode'];
  let base: string | null;
  let head: string | null;
  let baseLabel: string;
  let headLabel: string;
  const range = /^(.*?)(\.\.\.?)(.*)$/.exec(ref);
  if (range) {
    mode = 'range';
    baseLabel = range[1] || 'HEAD';
    headLabel = range[3] || 'HEAD';
    head = await commit(git, headLabel);
    const from = await commit(git, baseLabel);
    if (!head || !from) return { error: `${ref} is not a range of commits in ${repo}.` };
    if (range[2] === '...') {
      const merged = await git(['merge-base', from, head]);
      base = merged.ok ? merged.out.trim() : null;
      if (!base) return { error: `${baseLabel} and ${headLabel} have no common commit.` };
    } else base = from;
  } else if ((await git(['rev-parse', '--verify', '-q', `refs/heads/${ref}`])).ok || (await git(['rev-parse', '--verify', '-q', `refs/remotes/${ref}`])).ok) {
    mode = 'branch';
    headLabel = ref;
    head = await commit(git, ref);
    const against = input.base ?? (await defaultBase(git));
    if (!against) return { error: `No main or master branch to compare ${ref} with. Name one with --base.` };
    baseLabel = against;
    const merged = await git(['merge-base', against, ref]);
    base = merged.ok ? merged.out.trim() : null;
    if (!head || !base) return { error: `${ref} and ${against} have no common commit. Name another base with --base.` };
    if (base === head) {
      return { error: `${ref} has nothing that ${against} lacks. Name a commit or a range a..b, or another base with --base.` };
    }
  } else {
    head = await commit(git, ref);
    if (!head) return { error: `${ref} is not a branch, commit or range in ${repo}, nor a file or folder.` };
    mode = 'commit';
    headLabel = ref === 'HEAD' ? head.slice(0, 7) : ref;
    if (input.base) {
      base = await commit(git, input.base);
      if (!base) return { error: `${input.base} is not a commit in ${repo}.` };
      baseLabel = input.base;
    } else {
      base = await commit(git, `${head}^`);
      baseLabel = base ? `${headLabel}^` : 'nothing (a root commit)';
      base ??= EMPTY_TREE;
    }
  }

  const names = await git(['diff', '--name-status', '-z', '-M', base, head]);
  if (!names.ok) return { error: names.error };
  const files = parseNameStatus(names.out);
  if (files.length === 0) return { error: `${ref} changes no files.` };
  const log = base === EMPTY_TREE ? await git(['log', '-1', '--format=%s', head]) : await git(['log', '--max-count=50', '--format=%s', head, '--not', base]);
  return {
    kind: 'ref',
    repo,
    mode,
    label: mode === 'range' ? ref : headLabel,
    base,
    baseLabel,
    head,
    headLabel,
    files,
    subjects: log.ok ? log.out.split('\n').map((s) => s.trim()).filter(Boolean) : [],
  };
}

/**
 * A repo at one commit, as context for a council analysis (docs/council.md): a target with no change
 * (its base is its head), which exportGit writes as target/ and an empty change.diff. No ref is HEAD.
 */
export async function resolveSnapshot(run: Runner, repo: string, ref: string | null, timeoutMs: number): Promise<GitTarget | { error: string }> {
  const name = ref ?? 'HEAD';
  if (!REF.test(name) || name.includes('..')) return { error: `"${name}" is not a branch or commit git accepts.` };
  const head = await commit(gitIn(run, repo, timeoutMs), name);
  if (!head) return { error: `${name} is not a branch or commit in ${repo}.` };
  return { kind: 'ref', repo, mode: 'commit', label: name, base: head, baseLabel: name, head, headLabel: name, files: [], subjects: [] };
}

/** `git diff --name-status -z`: status, path, and a second path for renames and copies, NUL-separated. */
export function parseNameStatus(out: string): ChangedFile[] {
  const parts = out.split('\0');
  const files: ChangedFile[] = [];
  for (let i = 0; i + 1 < parts.length; ) {
    const status = parts[i++]!;
    if (!status) break;
    if (/^[RC]/.test(status)) {
      const from = parts[i++]!;
      files.push({ status: status[0]!, path: parts[i++]!, from });
    } else files.push({ status: status[0]!, path: parts[i++]!, from: null });
  }
  return files.filter((f) => f.path);
}

/** Pathspecs that keep secret files out of the diff, in any case (`.ENV` too). */
const SECRET_PATHSPECS = SECRET_GLOBS.map((glob) => `:(exclude,icase,glob)**/${glob}`);

/**
 * How large a commit's tree may be to be copied for a review, checked before git archive writes it: the
 * same order as COPY_LIMITS for a folder. Each review keeps its copy until the cleanup removes the folder.
 */
export const GIT_EXPORT_LIMITS: Pick<CopyLimits, 'maxFiles' | 'maxBytes'> = { maxFiles: 10_000, maxBytes: 100 * 1024 * 1024 };

const megabytes = (bytes: number) => `${(bytes / 1048576).toFixed(bytes < 10 * 1048576 ? 1 : 0)} MB`;

/**
 * What stops the tree at head from being exported, from `git ls-tree -l` alone (no file is read or
 * written): over the limits, or paths a macOS disk keeps as one. Checked before git archive and tar
 * write anything, so a commit whose names collide (a link `a` and a path `A/x`, say) is never unpacked.
 */
async function treeProblem(git: Git, target: GitTarget, limits: Pick<CopyLimits, 'maxFiles' | 'maxBytes'>): Promise<string | null> {
  const listed = await git(['ls-tree', '-r', '-l', '-z', '--full-tree', target.head]);
  if (!listed.ok) return listed.error;
  const entries = listed.out.split('\0');
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const size = /^\d{6} blob [0-9a-f]+ +(\d+)\t/.exec(entry)?.[1];
    if (size === undefined) continue;
    files++;
    bytes += Number(size);
  }
  // A listing longer than run keeps belongs to a tree far over any limit.
  const over = listed.truncated || files > limits.maxFiles || bytes > limits.maxBytes;
  if (over) {
    const size = listed.truncated ? 'so many files that the list of their names alone passes 10 MB' : `${files} files, ${megabytes(bytes)}`;
    return `The tree at ${target.headLabel} holds ${size}; a review copies at most ${limits.maxFiles} files and ${megabytes(limits.maxBytes)}. Review a folder of it by its path instead.`;
  }
  // Every entry (links and submodules too): on such a disk one would stand where the other is unpacked.
  const collisions = caseCollisions(entries.map((e) => /^\d{6} \w+ [0-9a-f]+ +[\d-]+\t([\s\S]+)$/.exec(e)?.[1]).filter((rel) => rel !== undefined));
  if (collisions.length === 0) return null;
  const shown = collisions.slice(0, 5).map(([a, b]) => `${JSON.stringify(a)} and ${JSON.stringify(b)}`);
  return (
    `The commit holds paths that differ only in case or Unicode form (${shown.join('; ')}${collisions.length > 5 ? `; ${collisions.length - 5} more` : ''}). ` +
    "This Mac's disk keeps each pair as one file, so the copy the reviewers read would hide one of them. Rename one of each pair and review again."
  );
}

/** Where tar is looked for, in order: macOS and most Linux systems have it at /usr/bin/tar, some at /bin/tar. */
export const TAR_PLACES = ['/usr/bin/tar', '/bin/tar'];

/**
 * The system's tar by its full path, never one found on PATH: a review unpacks untrusted work, so the
 * program that does it is the one the system ships, with its known defaults, not whatever a PATH entry
 * puts first. exportGit looks it up once. null when none of `places` is an executable file.
 */
export async function findTar(places: readonly string[] = TAR_PLACES): Promise<string | null> {
  for (const place of places) {
    const info = await stat(place).catch(() => null);
    if (info?.isFile() && (await access(place, constants.X_OK).then(() => true, () => false))) return place;
  }
  return null;
}
let systemTar: Promise<string | null> | null = null;

/** change.diff and target/ (the tree at head) in `dest`, filtered by the context level. */
export async function exportGit(
  run: Runner,
  target: GitTarget,
  dest: string,
  context: Context,
  timeoutMs: number,
  limits: Pick<CopyLimits, 'maxFiles' | 'maxBytes'> = GIT_EXPORT_LIMITS,
  tarPlaces: readonly string[] = TAR_PLACES,
): Promise<ExportResult | { error: string }> {
  const git = gitIn(run, target.repo, timeoutMs);
  const problem = await treeProblem(git, target, limits);
  if (problem) return { error: problem };
  if (tarPlaces === TAR_PLACES) systemTar ??= findTar();
  const tarProgram = await (tarPlaces === TAR_PLACES ? systemTar : findTar(tarPlaces));
  if (!tarProgram) return { error: `No tar program at ${tarPlaces.join(' or ')}; a review of a commit needs one to unpack it.` };
  const tree = path.join(dest, 'target');
  await mkdir(tree, { recursive: true, mode: 0o700 });
  const tar = path.join(dest, '.target.tar');
  // git writes the diff itself: run keeps only 10 MB of output, and a diff can be larger.
  const diffFile = path.join(dest, 'change.diff');
  await writeFile(diffFile, '', { mode: 0o600 });
  // --no-ext-diff and --no-textconv: no diff program a repo's config names is ever run.
  const diff = await git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', `--output=${diffFile}`, target.base, target.head, '--', '.', ...SECRET_PATHSPECS]);
  if (!diff.ok) return { error: diff.error };
  const archive = await git(['archive', '--format=tar', '-o', tar, target.head]);
  if (!archive.ok) return { error: archive.error };
  const untar = await run(tarProgram, ['-xf', tar, '-C', tree], { timeoutMs });
  await rm(tar, { force: true });
  if (untar.code !== 0) return { error: describeFailure('tar', untar, timeoutMs) };
  // git archive obeys the reviewed commit's own .gitattributes: export-ignore would keep a file out of
  // the copy the seats read as "the work as it stands" while change.diff still shows it.
  const complete = await restoreIgnored(target.repo, target.head, tree, timeoutMs);
  if ('error' in complete) return complete;
  const changed = new Set(target.files.map((f) => f.path));
  return { ...(await filterTree(tree, context, changed)), restored: complete.restored, attributes: complete.attributes };
}

/**
 * since.diff for a follow-up round: what changed in the work between the head an earlier review saw and
 * the head under review now, without secret files, as change.diff is written. An error when the earlier
 * head is no longer in the repo (the branch was rebased and the commit collected) or git fails.
 */
export async function exportSince(run: Runner, repo: string, from: string, to: string, file: string, timeoutMs: number): Promise<{ ok: true } | { error: string }> {
  const git = gitIn(run, repo, timeoutMs);
  const known = await git(['cat-file', '-e', `${from}^{commit}`]);
  if (!known.ok) return { error: `the commit the earlier round saw (${from.slice(0, 10)}) is no longer in the repo` };
  await writeFile(file, '', { mode: 0o600 });
  const diff = await git(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', `--output=${file}`, from, to, '--', '.', ...SECRET_PATHSPECS]);
  return diff.ok ? { ok: true } : { error: diff.error };
}

/** Regular files in a git tree: ls-tree modes 100644 and 100755 (not links, not submodules). */
const FILE_MODES = new Set(['100644', '100755']);
/** What may be put back into target/ from the commit, in all. */
const MAX_RESTORED_BYTES = 200 * 1024 * 1024;

/**
 * A path as a macOS disk compares names, or coarser: APFS (by default) and HFS+ ignore case and Unicode
 * form. Upper then lower case folds more than lower case alone (ſ and s, ς and σ, ﬁ and fi), so this
 * may find a pair the disk keeps apart, which only costs a refusal. What it misses, notUnderOwnName
 * finds on the disk itself after the export.
 */
const folded = (rel: string) => rel.normalize('NFD').toUpperCase().toLowerCase().normalize('NFD');

/**
 * Paths of a git tree that such a disk keeps as one: two that differ only in case or Unicode form
 * (Foo.js and foo.js), or a file where another path needs a folder of the same name. Extracted into
 * target/, one would hide the other, so the copy the seats read would not be the commit.
 */
export function caseCollisions(paths: readonly string[]): Array<[string, string]> {
  const files = new Map<string, string>();
  const folders = new Map<string, string>();
  const pairs: Array<[string, string]> = [];
  for (const rel of paths) {
    const key = folded(rel);
    const other = files.get(key);
    if (other === undefined) files.set(key, rel);
    else if (other !== rel) pairs.push([other, rel]);
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/');
      if (!folders.has(folded(folder))) folders.set(folded(folder), folder);
    }
  }
  for (const [key, rel] of files) {
    const folder = folders.get(key);
    if (folder !== undefined) pairs.push([rel, `${folder}/`]);
  }
  return pairs;
}

/**
 * Files of the commit that `tree` does not hold under their own name: the disk keeps them as one with
 * another file (by its own idea of case and Unicode form), or they could not be written. A folder may
 * differ in case (Src/a.js and src/b.js share one folder and lose nothing); the file name itself must
 * be there exactly, as readdir lists it.
 */
export async function notUnderOwnName(tree: string, rels: readonly string[], list: (dir: string) => Promise<string[]> = (dir) => readdir(dir)): Promise<string[]> {
  // Each folder is read and indexed once, so a commit with many files in one folder costs one pass
  // over that folder, not one per file. A file is found by its name in either Unicode form (HFS+
  // stores names decomposed; caseCollisions refused pairs that differ only so), a folder as folded.
  type Listing = { exact: Map<string, string>; folders: Map<string, string> } | null;
  const listings = new Map<string, Listing>();
  const indexed = async (dir: string): Promise<Listing> => {
    if (!listings.has(dir)) {
      const names = await list(dir).catch(() => null);
      listings.set(dir, names && { exact: new Map(names.map((n) => [n.normalize('NFD'), n])), folders: new Map(names.map((n) => [folded(n), n])) });
    }
    return listings.get(dir)!;
  };
  const lost: string[] = [];
  for (const rel of rels) {
    const parts = rel.split('/');
    let dir = tree;
    let found = true;
    for (const [i, part] of parts.entries()) {
      const listing = await indexed(dir);
      const last = i === parts.length - 1;
      const name = last ? listing?.exact.get(part.normalize('NFD')) : listing?.folders.get(folded(part));
      if (name === undefined) {
        found = false;
        break;
      }
      dir = path.join(dir, name);
    }
    if (!found) lost.push(rel);
  }
  return lost;
}

/** Names Windows keeps for devices, in any case and with any extension: `nul.txt` opens the device. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * A path from a git tree that stays inside target/ when joined to it. git splits on `/` only, so a
 * part with a backslash is refused on every system (Windows reads it as a separator); on Windows also
 * a `:` (a drive or a stream), a device name and a trailing dot or space, which Windows drops.
 */
export function plainPath(rel: string, platform: NodeJS.Platform = process.platform): boolean {
  if (rel.includes('\uFFFD')) return false;
  return rel.split('/').every(
    (part) =>
      part !== '' &&
      part !== '.' &&
      part !== '..' &&
      part.toLowerCase() !== '.git' &&
      !part.includes('\\') &&
      (platform !== 'win32' || (!part.includes(':') && !WINDOWS_DEVICE.test(part) && !/[. ]$/.test(part))),
  );
}

/** Whether `rel` joined to `tree` is still below it, as the system's own path rules see it. */
export function staysInside(tree: string, rel: string, paths: typeof path.posix = path): boolean {
  const back = paths.relative(tree, paths.join(tree, rel));
  return back !== '' && back !== '..' && !back.startsWith(`..${paths.sep}`) && !paths.isAbsolute(back);
}

/**
 * Compares target/ with `git ls-tree` of head and writes every regular file git archive left out
 * from the commit itself (git cat-file), so target/ holds the whole commit. Also says which export
 * attributes the commit's .gitattributes files use. A file is never written through a link or over
 * anything already there.
 */
export async function restoreIgnored(
  repo: string,
  head: string,
  tree: string,
  timeoutMs: number,
): Promise<{ restored: string[]; attributes: string[] } | { error: string }> {
  const listed = await gitBytes(repo, ['ls-tree', '-r', '-z', '-l', '--full-tree', head], null, timeoutMs);
  if ('error' in listed) return listed;
  const entries = listed.out.toString('utf8').split('\0');
  // exportGit refused paths that collide before anything was unpacked (treeProblem): on such a disk
  // lstat finds foo.js for Foo.js, so the missing-file check below would count a hidden file as present.
  const missing: Array<{ sha: string; rel: string; size: number }> = [];
  const attributeFiles: string[] = [];
  const files: string[] = [];
  for (const entry of entries) {
    const match = /^(\d{6}) blob ([0-9a-f]{40,64}) +(\d+)\t([\s\S]+)$/.exec(entry);
    if (!match || !FILE_MODES.has(match[1]!)) continue;
    const [, , sha, size, rel] = match as unknown as [string, string, string, string, string];
    if (path.posix.basename(rel) === '.gitattributes') attributeFiles.push(sha);
    if (!plainPath(rel) || !staysInside(tree, rel)) continue;
    files.push(rel);
    const there = await lstat(path.join(tree, rel)).then(
      () => true,
      () => false,
    );
    if (!there) missing.push({ sha, rel, size: Number(size) });
  }
  const total = missing.reduce((sum, m) => sum + m.size, 0);
  if (total > MAX_RESTORED_BYTES) {
    return { error: `git archive left out ${missing.length} files (${Math.round(total / 1048576)} MB) that the commit's .gitattributes marks export-ignore: too much to put back.` };
  }
  const blobs = await readBlobs(repo, [...new Set([...attributeFiles, ...missing.map((m) => m.sha)])], timeoutMs);
  if ('error' in blobs) return blobs;

  const attributes = new Set<string>();
  for (const sha of attributeFiles) {
    const text = blobs.get(sha)?.toString('utf8') ?? '';
    for (const attribute of ['export-ignore', 'export-subst']) if (new RegExp(`(^|\\s)[-!]?${attribute}\\b`, 'm').test(text)) attributes.add(attribute);
  }

  const restored: string[] = [];
  for (const { sha, rel } of missing) {
    const body = blobs.get(sha);
    if (!body) continue;
    const parts = rel.split('/');
    let dir = tree;
    let blocked = false;
    for (const part of parts.slice(0, -1)) {
      dir = path.join(dir, part);
      const info = await lstat(dir).catch(() => null);
      if (!info) await mkdir(dir, { mode: 0o700 });
      else if (!info.isDirectory()) {
        // A link or a file where a folder should be: never written through.
        blocked = true;
        break;
      }
    }
    if (blocked) continue;
    // wx: created here or not at all, never through a link at the last step.
    const wrote = await writeFile(path.join(dir, parts.at(-1)!), body, { mode: 0o600, flag: 'wx' }).then(
      () => true,
      () => false,
    );
    if (wrote) restored.push(rel);
  }
  // Whatever the disk folds that caseCollisions did not foresee: a file found here under another
  // name was counted as present above, or could not be written beside it.
  const lost = await notUnderOwnName(tree, files);
  if (lost.length > 0) {
    const shown = lost.slice(0, 5).map((rel) => JSON.stringify(rel));
    return {
      error:
        `${lost.length === 1 ? 'A file' : `${lost.length} files`} of the commit ${lost.length === 1 ? 'is' : 'are'} not in the copy under ${lost.length === 1 ? 'its' : 'their'} own name (${shown.join(', ')}${lost.length > 5 ? `, ${lost.length - 5} more` : ''}): ` +
        "this Mac's disk keeps it as one with another file whose name differs only in case or Unicode form, or a link in the commit stands where its folder should be. " +
        'The reviewers would not read it. Rename the file or the link and review again.',
    };
  }
  return { restored, attributes: [...attributes].sort() };
}

/** git in `repo` with raw bytes out (paths and file contents are not always UTF-8), and optional input. */
function gitBytes(repo: string, args: string[], input: string | null, timeoutMs: number): Promise<{ out: Buffer } | { error: string }> {
  return new Promise((resolve) => {
    // ls-tree and cat-file read objects only, through no driver: the fixed keys are enough (src/gitSafe.ts).
    const child = spawn('git', ['-C', repo, ...args], { env: childEnv(process.env, { ...GIT_NO_PROGRAMS_ENV }), stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let failed: string | null = null;
    const timer = setTimeout(() => {
      failed = `git ${args[0]} took longer than ${Math.round(timeoutMs / 1000)} s`;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESTORED_BYTES * 2) {
        failed = `git ${args[0]} printed more than ${Math.round((MAX_RESTORED_BYTES * 2) / 1048576)} MB`;
        child.kill('SIGKILL');
      } else chunks.push(chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 4000) stderr += chunk;
    });
    child.on('error', (err) => {
      failed ??= `git ${args[0]}: ${err.message}`;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (failed) resolve({ error: failed });
      else if (code !== 0) resolve({ error: `git ${args[0]} failed: ${stderr.trim() || `exit ${code}`}` });
      else resolve({ out: Buffer.concat(chunks) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

/** Blobs by id, from one `git cat-file --batch`. */
async function readBlobs(repo: string, shas: string[], timeoutMs: number): Promise<Map<string, Buffer> | { error: string }> {
  const blobs = new Map<string, Buffer>();
  if (shas.length === 0) return blobs;
  const result = await gitBytes(repo, ['cat-file', '--batch'], `${shas.join('\n')}\n`, timeoutMs);
  if ('error' in result) return result;
  const out = result.out;
  let at = 0;
  while (at < out.length) {
    const newline = out.indexOf(0x0a, at);
    if (newline < 0) break;
    const header = out.subarray(at, newline).toString('utf8').split(' ');
    at = newline + 1;
    if (header.length !== 3) continue; // "<sha> missing"
    const size = Number(header[2]);
    blobs.set(header[0]!, out.subarray(at, at + size));
    at += size + 1;
  }
  return blobs;
}

/**
 * Walks `tree` and removes what the context level leaves out. Links go too: one in a repo could point
 * a reviewer at a file outside the review folder.
 */
export async function filterTree(tree: string, context: Context, changed: Set<string>): Promise<ExportResult> {
  const result: ExportResult = { files: 0, bytes: 0, leftOut: [], renamed: [], restored: [], attributes: [] };
  const changedInside = (rel: string) => [...changed].some((c) => c.startsWith(`${rel}/`));
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      const kind = classify(childRel);
      const kept = keeps(kind, context, changed.has(childRel));
      // A notes folder with a changed file in it is opened, so only its unchanged files go.
      const open = !kept && entry.isDirectory() && kind === 'notes' && changedInside(childRel);
      if (entry.isSymbolicLink() || (!kept && !open)) {
        await rm(full, { recursive: true, force: true });
        if (kind !== 'junk') result.leftOut.push(entry.isSymbolicLink() ? `${childRel} (a link)` : entry.isDirectory() ? `${childRel}/` : childRel);
        continue;
      }
      // Kept agent files (context full) are renamed so they read as data.
      const renamed = kind === 'agent' ? dataName(entry.name, entry.isDirectory()) : null;
      const at = renamed ? path.join(dir, renamed) : full;
      if (renamed) {
        await rename(full, at);
        result.renamed.push(entry.isDirectory() ? `${childRel}/` : childRel);
      }
      const atRel = renamed ? (rel ? `${rel}/${renamed}` : renamed) : childRel;
      if (entry.isDirectory()) await walk(at, atRel);
      else if (entry.isFile()) {
        result.files++;
        result.bytes += (await lstat(at)).size;
      }
    }
  };
  await walk(tree, '');
  return result;
}

export interface CopyLimits {
  maxFiles: number;
  maxBytes: number;
  maxFileBytes: number;
}

export const COPY_LIMITS: CopyLimits = { maxFiles: 2000, maxBytes: 50 * 1024 * 1024, maxFileBytes: 5 * 1024 * 1024 };

/** Files a review needs whatever the limit: licences, notices, the readme and the like, wherever they are. */
const FIRST_FILES = /^(readme|license|licence|copying|notice|third[_-]?party[\w-]*|security|changelog|contributing|authors|code_of_conduct)(\.[\w.-]+)?$/i;

/**
 * A copy of a file or folder into target/. The path is the subject, so author notes in it stay. Agent
 * files in it are left out below full; kept ones (at full, or when the subject is itself an agent file
 * or folder) get a data name (dataName). Links are not followed.
 */
export async function exportPath(source: string, dest: string, context: Context, limits: CopyLimits = COPY_LIMITS): Promise<ExportResult> {
  const result: ExportResult = { files: 0, bytes: 0, leftOut: [], renamed: [], restored: [], attributes: [] };
  const tree = path.join(dest, 'target');
  await mkdir(tree, { recursive: true, mode: 0o700 });
  const top = path.basename(source);
  const info = await lstat(source);
  const subjectIsAgent = classify(top) === 'agent';
  /** The name a file or folder is copied under, recording a data name. */
  const named = (name: string, isDirectory: boolean, shown: string) => {
    const data = dataName(name, isDirectory);
    if (data) result.renamed.push(isDirectory ? `${shown}/` : shown);
    return data ?? name;
  };

  const copyOne = async (from: string, shown: string, to: string, size: number) => {
    const why =
      size > limits.maxFileBytes ? `over the size limit of ${megabytes(limits.maxFileBytes)}`
      : result.files >= limits.maxFiles ? `past the limit of ${limits.maxFiles} files`
      : result.bytes + size > limits.maxBytes ? `past the limit of ${megabytes(limits.maxBytes)} in all`
      : null;
    if (why) {
      result.leftOut.push(`${shown} (${why})`);
      return;
    }
    await mkdir(path.dirname(path.join(tree, to)), { recursive: true, mode: 0o700 });
    await copyFile(from, path.join(tree, to));
    result.files++;
    result.bytes += size;
  };

  if (info.isFile()) {
    await copyOne(source, top, named(top, false, top), info.size);
    return result;
  }
  /** Files to copy, in walk order; the limits apply in copy order, the first files going before the rest. */
  const found: Array<{ from: string; shown: string; to: string; size: number; first: boolean }> = [];
  /** `rel` is the path under the subject, `out` the same path as copied (data names applied). */
  const walk = async (dir: string, rel: string, out: string): Promise<void> => {
    for (const entry of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const shown = `${top}/${childRel}`;
      const full = path.join(dir, entry.name);
      const kind = classify(childRel);
      if (kind === 'junk' || kind === 'secret' || (kind === 'agent' && context !== 'full' && !subjectIsAgent)) {
        if (kind !== 'junk') result.leftOut.push(entry.isDirectory() ? `${shown}/` : shown);
        continue;
      }
      if (!entry.isDirectory() && !entry.isFile()) {
        // Never followed (a link could point outside the folder), but named, as the git copy names them.
        result.leftOut.push(`${shown} (${entry.isSymbolicLink() ? 'a link' : 'not a regular file'})`);
        continue;
      }
      const childOut = `${out}/${kind === 'agent' || subjectIsAgent ? named(entry.name, entry.isDirectory(), shown) : entry.name}`;
      if (entry.isDirectory()) await walk(full, childRel, childOut);
      else found.push({ from: full, shown, to: childOut, size: (await lstat(full)).size, first: !rel || kind === 'notes' || FIRST_FILES.test(entry.name) });
    }
  };
  await walk(source, '', subjectIsAgent ? named(top, true, top) : top);
  // The limits cut what comes last, so the files at the root and the documentation go first.
  for (const file of [...found.filter((f) => f.first), ...found.filter((f) => !f.first)]) await copyOne(file.from, file.shown, file.to, file.size);
  return result;
}
