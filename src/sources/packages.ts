import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { log } from '../log.ts';
import { isRecord } from '../parsers/errors.ts';
import { type OutdatedPackage, parseNpmOutdated } from '../parsers/outdated.ts';
import { type Runner, describeFailure } from '../run.ts';
import type { Repo } from './repos.ts';

export type PackageCheck =
  | { state: 'ok'; checkedAt: number; durationMs: number; packages: OutdatedPackage[] }
  | { state: 'error'; checkedAt: number; durationMs: number; error: string }
  | { state: 'skipped'; checkedAt: number; cause: SkipCause; reason: string };

export type SkipCause = 'cloud' | 'not-installed';

export interface PackageStatus {
  check: PackageCheck | null;
  pending: boolean;
}

export interface PackageCheckerOptions {
  run: Runner;
  cacheFile: string;
  concurrency: number;
  timeoutMs: number;
  maxAgeMs: number;
  now?: () => number;
  /** Repos to leave alone (the ones hidden from the page): never queued, and dropped if already waiting. */
  ignore?: (repoPath: string) => boolean;
  /**
   * The registry every check asks, whatever a repo's .npmrc says: a URL, or a function that finds it (ownNpmRegistry),
   * called once and its answer kept for this checker. The public registry when absent or when the function fails.
   */
  registry?: string | (() => Promise<string>);
}

const CACHE_VERSION = 1;

/** What `npm outdated` is held to (see #check): the person's registry, never a repo's, and the system git. */
const NPM_REGISTRY = 'https://registry.npmjs.org/';
const NPM_GIT = '/usr/bin/git';

/**
 * The registry the person's own npm gives outside any repo (`npm config get registry` run in `home`: ~/.npmrc, the
 * environment, npm's own default), so a private default registry keeps working while a scanned repo's .npmrc has
 * no say. The public registry when npm fails or answers with anything but an http(s) URL.
 */
export async function ownNpmRegistry(runner: Runner, home: string, timeoutMs = 20_000): Promise<string> {
  const result = await runner('npm', ['config', 'get', 'registry'], { cwd: home, timeoutMs, env: { npm_config_update_notifier: 'false' } });
  const url = result.stdout.trim();
  const answered = result.spawnError === null && !result.timedOut && result.code === 0;
  if (answered && /^https?:\/\/\S+$/.test(url)) return url;
  // Said once: the checker keeps this answer until the server restarts, and a private registry's owner would otherwise see only errors.
  const why = result.spawnError !== null
    ? result.spawnError
    : result.timedOut
      ? `npm config get registry timed out after ${timeoutMs} ms`
      : result.code !== 0
        ? `npm config get registry exited with code ${result.code}: ${(result.stderr || result.stdout).trim().split('\n')[0]?.slice(0, 200) ?? ''}`
        : `npm config get registry answered "${url.slice(0, 100)}", which is not an http(s) URL`;
  log('packages', `the registry of your own npm could not be read (${why}); npm outdated uses ${NPM_REGISTRY} instead until Bulbboard restarts.`);
  return NPM_REGISTRY;
}

export const NOT_INSTALLED_REASON =
  'Dependencies are not installed in this clone, so there is nothing to compare. Run npm install here to see versions.';

export const CLOUD_REASON =
  'Some files in this clone are only in iCloud, and npm outdated would make macOS download them. To include it, select the folder in Finder and choose Download Now.';

/**
 * Runs `npm outdated --json` per repo through a small queue and keeps the results on disk.
 * npm can take minutes on a slow registry, so checks are cached for maxAgeMs and capped by a timeout.
 */
export class PackageChecker {
  #options: PackageCheckerOptions;
  #now: () => number;
  #ignore: (repoPath: string) => boolean;
  #results = new Map<string, PackageCheck>();
  #repos = new Map<string, Repo>();
  #queue: string[] = [];
  #running = new Set<string>();
  #saving: Promise<void> = Promise.resolve();
  #idleWaiters: Array<() => void> = [];

  constructor(options: PackageCheckerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#ignore = options.ignore ?? (() => false);
  }

  async load(): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(this.#options.cacheFile, 'utf8'));
    } catch {
      return;
    }
    if (!isRecord(raw) || raw.version !== CACHE_VERSION || !isRecord(raw.results)) return;
    for (const [repoPath, check] of Object.entries(raw.results)) {
      if (isRecord(check) && typeof check.state === 'string' && typeof check.checkedAt === 'number') {
        this.#results.set(repoPath, check as unknown as PackageCheck);
      }
    }
  }

  status(repoPath: string): PackageStatus {
    return {
      check: this.#results.get(repoPath) ?? null,
      pending: this.#running.has(repoPath) || this.#queue.includes(repoPath),
    };
  }

  get queue(): { running: number; queued: number } {
    return { running: this.#running.size, queued: this.#queue.length };
  }

  /**
   * Queues every npm repo whose last check is missing, too old, or skipped for a reason that has gone.
   * Ignored repos are left out; once one is no longer ignored, the next call checks it if its result is out of date.
   */
  ensureFresh(repos: Repo[]): void {
    for (const repo of repos) {
      if (!repo.hasPackageJson || this.#ignore(repo.path)) continue;
      this.#repos.set(repo.path, repo);
      const check = this.#results.get(repo.path);
      const stale =
        !check ||
        this.#now() - check.checkedAt > this.#options.maxAgeMs ||
        (check.state === 'skipped' && skipCause(repo) === null);
      if (stale) this.#enqueue(repo.path);
    }
    this.#pump();
  }

  /** Queues one repo whatever the age of its last check. False when the path is not a known npm repo, or is ignored. */
  request(repoPath: string): boolean {
    if (!this.#repos.has(repoPath) || this.#ignore(repoPath)) return false;
    this.#enqueue(repoPath);
    this.#pump();
    return true;
  }

  /** Resolves when the queue is empty and nothing is running. Used by tests. */
  idle(): Promise<void> {
    if (this.#running.size === 0 && this.#queue.length === 0) return this.#saving;
    return new Promise<void>((resolve) => this.#idleWaiters.push(resolve)).then(() => this.#saving);
  }

  #enqueue(repoPath: string): void {
    if (!this.#running.has(repoPath) && !this.#queue.includes(repoPath)) this.#queue.push(repoPath);
  }

  #pump(): void {
    while (this.#running.size < this.#options.concurrency && this.#queue.length > 0) {
      const repoPath = this.#queue.shift()!;
      // Hidden while it waited.
      if (this.#ignore(repoPath)) continue;
      this.#running.add(repoPath);
      void this.#check(repoPath).then((check) => {
        this.#results.set(repoPath, check);
        this.#running.delete(repoPath);
        this.#persist();
        this.#pump();
        if (this.#running.size === 0 && this.#queue.length === 0) {
          for (const resolve of this.#idleWaiters.splice(0)) resolve();
        }
      });
    }
  }

  #registry: Promise<string> | null = null;
  /** The registry of every check of this checker: found on the first, kept after. */
  #registryOf(): Promise<string> {
    const { registry } = this.#options;
    this.#registry ??= (typeof registry === 'function' ? registry() : Promise.resolve(registry ?? NPM_REGISTRY)).catch((error: unknown) => {
      log('packages', `the registry of your own npm could not be read (${(error as Error)?.message ?? String(error)}); npm outdated uses ${NPM_REGISTRY} instead until Bulbboard restarts.`);
      return NPM_REGISTRY;
    });
    return this.#registry;
  }

  async #check(repoPath: string): Promise<PackageCheck> {
    const checkedAt = this.#now();
    const repo = this.#repos.get(repoPath);
    const cause = repo ? skipCause(repo) : null;
    if (cause !== null) return { state: 'skipped', checkedAt, cause, reason: SKIP_REASON[cause] };
    const { timeoutMs } = this.#options;
    // npm reads the .npmrc of the repo it runs in, and an environment variable named in it (`${NAME}`), so a repo
    // could point npm at a registry of its own with a token taken from our environment. The environment wins over
    // every .npmrc: the registry (the person's own, found once), the git program and the install scripts are fixed here.
    const registry = await this.#registryOf();
    const result = await this.#options.run('npm', ['outdated', '--json'], {
      cwd: repoPath,
      timeoutMs,
      // Only these: whatever else the server's environment holds (tokens from a shell profile, say) is not there for a
      // repo's .npmrc to name with `${NAME}`, whichever registry or scope it points npm at.
      env: {
        PATH: process.env.PATH ?? '',
        HOME: process.env.HOME ?? homedir(),
        npm_config_update_notifier: 'false',
        npm_config_fund: 'false',
        npm_config_git: NPM_GIT,
        npm_config_registry: registry,
        npm_config_ignore_scripts: 'true',
      },
      replaceEnv: true,
    });
    const durationMs = result.durationMs;
    // Exit code 1 means "something is outdated", not failure. npm also prints its own errors as JSON.
    if (!result.timedOut && result.spawnError === null && result.stdout.trim() !== '') {
      try {
        const packages = parseNpmOutdated(result.stdout);
        if (result.code === 0 || result.code === 1) return { state: 'ok', checkedAt, durationMs, packages };
      } catch (err) {
        return { state: 'error', checkedAt, durationMs, error: (err as Error).message };
      }
    }
    if (result.code === 0 && !result.timedOut) return { state: 'ok', checkedAt, durationMs, packages: [] };
    return { state: 'error', checkedAt, durationMs, error: describeFailure('npm outdated', result, timeoutMs) };
  }

  #persist(): void {
    const file = this.#options.cacheFile;
    const body = JSON.stringify({ version: CACHE_VERSION, results: Object.fromEntries(this.#results) });
    this.#saving = this.#saving
      .then(async () => {
        await mkdir(path.dirname(file), { recursive: true });
        const temp = `${file}.${process.pid}.tmp`;
        await writeFile(temp, body);
        await rename(temp, file);
      })
      .catch(() => {
        // A failed cache write only costs a re-check after restart.
      });
  }
}

const SKIP_REASON: Record<SkipCause, string> = { cloud: CLOUD_REASON, 'not-installed': NOT_INSTALLED_REASON };

function skipCause(repo: Repo): SkipCause | null {
  // Evicted git files mean a stale clone, so node_modules is most likely evicted too.
  if (repo.cloud.npm || repo.cloud.git) return 'cloud';
  if (!repo.hasNodeModules) return 'not-installed';
  return null;
}
