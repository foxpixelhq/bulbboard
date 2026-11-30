import { access, readdir } from 'node:fs/promises';
import path from 'node:path';
import { GIT_NO_PROGRAMS_ENV, safeGitEnv } from '../gitSafe.ts';
import { type GitStatus, parseGitStatusV2 } from '../parsers/git.ts';
import { type Runner, describeFailure, mapLimit } from '../run.ts';
import { TIMING } from '../timing.ts';

export interface FoundRepo {
  path: string;
  root: string;
  /** Path relative to its root, e.g. "ada-labs/ada-labs". */
  name: string;
}

export interface Repo extends FoundRepo {
  /** Which tools' files iCloud Drive has moved to the cloud. Those tools are not run here. */
  cloud: { git: boolean; npm: boolean };
  git: GitStatus | null;
  gitError: string | null;
  origin: string | null;
  hasPackageJson: boolean;
  hasNodeModules: boolean;
}

const SKIP = new Set(['node_modules', 'Library', 'DerivedData', 'Pods', 'vendor', 'dist', 'build']);

/** Folders holding a .git entry (folder, or file for worktrees), up to `depth` levels below each root. */
export async function findRepos(roots: string[], depth: number): Promise<FoundRepo[]> {
  const found = new Map<string, FoundRepo>();
  for (const root of roots) await walk(root, root, depth, found);
  return [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
}

async function walk(root: string, dir: string, depthLeft: number, found: Map<string, FoundRepo>): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  const folders = entries.filter(
    (e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name) && !e.name.endsWith('.app'),
  );
  await Promise.all(
    folders.map(async (entry) => {
      const full = path.join(dir, entry.name);
      if (await exists(path.join(full, '.git'))) {
        const previous = found.get(full);
        if (!previous || root.length > previous.root.length) {
          found.set(full, { path: full, root, name: path.relative(root, full) });
        }
        return;
      }
      if (depthLeft > 1) await walk(root, full, depthLeft - 1, found);
    }),
  );
}

/**
 * Reads repo state with `git -C`, never by changing into the clone. `--no-optional-locks` keeps
 * `git status` from writing the index, so it cannot collide with a session committing in that repo.
 */
export async function readRepo(found: FoundRepo, run: Runner, timeoutMs: number): Promise<Repo> {
  const [cloud, hasPackageJson, hasNodeModules] = await Promise.all([
    cloudOnlyFiles(found.path, run, timeoutMs),
    exists(path.join(found.path, 'package.json')),
    exists(path.join(found.path, 'node_modules')),
  ]);
  if (cloud.git) {
    return { ...found, cloud, git: null, gitError: null, origin: null, hasPackageJson, hasNodeModules };
  }
  const [status, origin] = await Promise.all([readStatus(found.path, run, timeoutMs), readOrigin(found.path, run, timeoutMs)]);
  return { ...found, cloud, ...status, origin, hasPackageJson, hasNodeModules };
}

async function readStatus(repoPath: string, run: Runner, timeoutMs: number): Promise<Pick<Repo, 'git' | 'gitError'>> {
  const env = await safeGitEnv(run, repoPath, timeoutMs);
  const status = await run('git', ['--no-optional-locks', '-C', repoPath, 'status', '--porcelain=v2', '--branch'], { timeoutMs, env });
  if (status.code !== 0) return { git: null, gitError: describeFailure('git status', status, timeoutMs) };
  try {
    return { git: parseGitStatusV2(status.stdout), gitError: null };
  } catch (err) {
    return { git: null, gitError: (err as Error).message };
  }
}

async function readOrigin(repoPath: string, run: Runner, timeoutMs: number): Promise<string | null> {
  const origin = await run('git', ['-C', repoPath, 'config', '--get', 'remote.origin.url'], { timeoutMs, env: { ...GIT_NO_PROGRAMS_ENV } });
  return origin.code === 0 ? origin.stdout.trim() || null : null;
}

/** What a scan read of one repo, and when, so the next scan reads only what is due. */
interface Known {
  cloud: Repo['cloud'];
  cloudAt: number;
  origin: string | null;
  originAt: number;
  status: Pick<Repo, 'git' | 'gitError'>;
  statusAt: number;
  /** It had a live session at the last scan: its status is read once more after the session ends. */
  hadSession: boolean;
}

/**
 * Scans the repos every poll, but runs only what is due: git status of a repo with a live session on
 * every scan, of the others every TIMING.repos.quietStatusMs; its origin and whether iCloud Drive moved
 * its files out every TIMING.repos.slowMs. With a few hundred repos most scans run a handful of
 * processes instead of four per repo. forget() makes the next scan read everything (Read now).
 */
export class RepoScanner {
  #run: Runner;
  #timeoutMs: number;
  #now: () => number;
  #timing: { quietStatusMs: number; slowMs: number };
  #known = new Map<string, Known>();

  constructor(options: { run: Runner; timeoutMs: number; now?: () => number; timing?: { quietStatusMs: number; slowMs: number } }) {
    this.#run = options.run;
    this.#timeoutMs = options.timeoutMs;
    this.#now = options.now ?? Date.now;
    this.#timing = options.timing ?? TIMING.repos;
  }

  forget(): void {
    this.#known.clear();
  }

  /** `withSession` tells which repos have a live session now. */
  async scan(roots: string[], depth: number, withSession: (repoPath: string) => boolean): Promise<Repo[]> {
    const found = await findRepos(roots, depth);
    const paths = new Set(found.map((f) => f.path));
    for (const known of [...this.#known.keys()]) if (!paths.has(known)) this.#known.delete(known);
    return mapLimit(found, 6, (repo) => this.#read(repo, withSession(repo.path)));
  }

  async #read(found: FoundRepo, busy: boolean): Promise<Repo> {
    const now = this.#now();
    const known = this.#known.get(found.path);
    const slow = (at: number | undefined) => at === undefined || now - at >= this.#timing.slowMs;
    const cloudDue = slow(known?.cloudAt);
    const [cloud, hasPackageJson, hasNodeModules] = await Promise.all([
      cloudDue || !known ? cloudOnlyFiles(found.path, this.#run, this.#timeoutMs) : known.cloud,
      exists(path.join(found.path, 'package.json')),
      exists(path.join(found.path, 'node_modules')),
    ]);
    const cloudAt = cloudDue || !known ? now : known.cloudAt;
    if (cloud.git) {
      const none = { git: null, gitError: null };
      this.#known.set(found.path, { cloud, cloudAt, origin: null, originAt: now, status: none, statusAt: now, hadSession: busy });
      return { ...found, cloud, ...none, origin: null, hasPackageJson, hasNodeModules };
    }
    // Back from iCloud since the last scan: nothing was read while it was away.
    const fresh = !known || known.cloud.git;
    const statusDue = fresh || busy || known.hadSession || now - known.statusAt >= this.#timing.quietStatusMs;
    const originDue = fresh || slow(known.originAt);
    const [status, origin] = await Promise.all([
      statusDue ? readStatus(found.path, this.#run, this.#timeoutMs) : known!.status,
      originDue ? readOrigin(found.path, this.#run, this.#timeoutMs) : known!.origin,
    ]);
    this.#known.set(found.path, {
      cloud,
      cloudAt,
      origin,
      originAt: originDue ? now : known!.originAt,
      status,
      statusAt: statusDue ? now : known!.statusAt,
      hadSession: busy,
    });
    return { ...found, cloud, ...status, origin, hasPackageJson, hasNodeModules };
  }
}

/**
 * iCloud Drive can move files out to the cloud ("dataless"). Reading one makes macOS download it,
 * so git status on a repo whose objects were evicted downloads the repo and takes minutes.
 * `find -flags` only reads metadata. Only the files each tool reads are checked: an evicted file
 * git never opens (for example .git/description) does not stop the scan.
 */
async function cloudOnlyFiles(repoPath: string, run: Runner, timeoutMs: number): Promise<Repo['cloud']> {
  if (process.platform !== 'darwin') return { git: false, npm: false };
  const dotGit = path.join(repoPath, '.git');
  const gitPaths = ['HEAD', 'index', 'config', 'packed-refs', 'objects'].map((p) => path.join(dotGit, p));
  const npmPaths = ['package.json', 'package-lock.json', 'node_modules/.package-lock.json'].map((p) =>
    path.join(repoPath, p),
  );
  // -maxdepth 2 reaches loose objects and packs under .git/objects. Missing paths only print to stderr.
  const find = (paths: string[]) =>
    run('find', [...paths, '-maxdepth', '2', '-flags', '+dataless', '-print', '-quit'], { timeoutMs });
  const [git, npm] = await Promise.all([find(gitPaths), find(npmPaths)]);
  return { git: git.stdout.trim() !== '', npm: npm.stdout.trim() !== '' };
}

async function exists(p: string): Promise<boolean> {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}
