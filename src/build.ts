// What this server runs, and what is on disk now. The server reads its code once, at start; the page
// is read from disk at each request. After a pull or a merge the two drift apart, and the page then
// talks to a server older than itself. BuildWatch notices: it keeps the version and commit the server
// started with, looks at the disk every minute (only file times, unless one changed), and says since
// when they differ. The page shows it as a bar with Restart to update (public/updates.js).
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { type ChangelogSection, ORIGIN_TAGS, buildLabel, compareVersions, packageVersion, parseChangelog, parseVersion, readVersion } from './updates.ts';
import { GIT_NO_PROGRAMS_ENV } from './gitSafe.ts';
import type { Runner } from './run.ts';

export interface Build {
  /** package.json's version. */
  version: string;
  /** git HEAD; null outside a clone of its own. */
  commit: string | null;
  /** Commits on top of the release tag of `version` (vX.Y.Z); null without that tag. */
  ahead: number | null;
  /** How the page, the menu bar and the log name it: "0.96.4", or "0.96.4 + 9 commits" (src/updates.ts, buildLabel). */
  label: string;
}

export interface BuildView {
  /** What this server started with, and runs. */
  running: Build;
  /** What is on disk now, as the last check saw it. */
  disk: Build;
  /** When this server first saw the disk differ from what it runs; null while they are the same. */
  staleSince: number | null;
  /**
   * The disk holds a later build than the one running: in a clone, the commit on disk has the running one in its history
   * (a pull, a merge); without git (npm or Homebrew in place), package.json's version is higher. false for another branch,
   * an older commit or a lower version; null when they are the same or nothing can say.
   */
  newer: boolean | null;
  /** When a look at the disk last saw one of its files change (a commit, a pull, a new package.json); null since the start. The restart onto a newer build waits until this is a minute old. */
  changedAt: number | null;
  /** CHANGELOG.md's Unreleased section as this server started with it; null without one. */
  unreleased: ChangelogSection | null;
}

export interface BuildWatchOptions {
  /** The folder Bulbboard runs from. */
  root: string;
  /**
   * Where the files that start next are: the version, the page's CHANGELOG, what is "on disk". For a Homebrew
   * install the saved path under `opt/`, which leads to the new version after `brew upgrade` while `root` (the old
   * Cellar) is removed; the same as `root` everywhere else.
   */
  stableRoot?: string;
  /** Once, when `root` no longer exists but the files at `stableRoot` do: brew replaced this version (src/updates.ts, restartAfterUpgrade). */
  onRootGone?: () => void;
  run: Runner;
  now?: () => number;
  /** Between looks at the disk. */
  everyMs?: number;
  /** After each look the timer makes (src/updates.ts, restartOntoNewer, decides whether that is the moment to restart). */
  onChecked?: () => void;
  gitTimeoutMs?: number;
  /** The environment that switches off the git keys that run a program (src/gitSafe.ts, safeGitEnv); read once. Left out, the fixed keys alone. */
  gitEnv?: () => Promise<Record<string, string>>;
}

/** Release tags: your own, then origin's as the update check fetched them. */
const TAG_REFS = ['refs/tags', ORIGIN_TAGS];
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };

const sameBuild = (a: Build, b: Build): boolean => a.version === b.version && a.commit === b.commit;
const build = (version: string, commit: string | null, ahead: number | null): Build => ({ version, commit, ahead, label: buildLabel({ version, ahead }) });

export class BuildWatch {
  #o: Required<BuildWatchOptions>;
  /** `onRootGone` already ran for this absence of root. */
  #goneTold = false;
  #running: Build = build('0.0.0', null, null);
  #disk: Build = this.#running;
  #staleSince: number | null = null;
  #newer: boolean | null = null;
  #changedAt: number | null = null;
  #unreleased: ChangelogSection | null = null;
  /** Where git keeps HEAD (per worktree) and the branches (shared); null outside a clone of its own. */
  #git: { dir: string; common: string } | null = null;
  /** The file times the disk was last read at: unchanged, and nothing is read again. */
  #seen = '';
  #checking: Promise<Build> | null = null;
  #timer: NodeJS.Timeout | null = null;

  constructor(options: BuildWatchOptions) {
    this.#o = {
      now: Date.now,
      everyMs: 60_000,
      gitTimeoutMs: 10_000,
      onRootGone: () => {},
      onChecked: () => {},
      gitEnv: async () => ({ ...GIT_NO_PROGRAMS_ENV }),
      ...options,
      stableRoot: options.stableRoot ?? options.root,
    };
  }

  /** Reads what the server starts with, then looks at the disk every `everyMs`. */
  async start(): Promise<void> {
    this.#git = await this.#gitDirs();
    this.#seen = await this.#signature();
    this.#running = await this.#read();
    this.#disk = this.#running;
    const changelog = await readFile(path.join(this.#o.stableRoot, 'CHANGELOG.md'), 'utf8').catch(() => null);
    this.#unreleased = changelog === null ? null : (parseChangelog(changelog).find((s) => s.version === 'Unreleased') ?? null);
    this.#timer = setInterval(() => void this.check().then(this.#o.onChecked, () => {}), this.#o.everyMs);
    this.#timer.unref();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  get running(): Build {
    return this.#running;
  }

  /** The git folder of the clone Bulbboard runs from (where `npm run release` leaves its mark); null outside a clone of its own. */
  get gitDir(): string | null {
    return this.#git?.dir ?? null;
  }

  view(): BuildView {
    return { running: this.#running, disk: this.#disk, staleSince: this.#staleSince, newer: this.#newer, changedAt: this.#changedAt, unreleased: this.#unreleased };
  }

  /** What is on disk now. Only file times, unless one of them changed; checks at the same time share one. */
  check(): Promise<Build> {
    this.#checking ??= this.#check().finally(() => {
      this.#checking = null;
    });
    return this.#checking;
  }

  /**
   * A Homebrew upgrade removes the Cellar this server runs from: new terminals could not start (spawn-helper is
   * in it) and the page files would answer 404. When root is gone and the saved path already holds the new
   * files, the owner is told once, so it restarts. Only where the saved path is another folder than
   * root: npm replaces its files in place, and a root that is briefly missing during `npm i -g` is no sign.
   */
  async #watchRoot(): Promise<void> {
    if (this.#o.stableRoot === this.#o.root) return;
    if (await stat(this.#o.root).then(() => true, () => false)) {
      this.#goneTold = false;
      return;
    }
    if (this.#goneTold) return;
    const version = packageVersion(await readFile(path.join(this.#o.stableRoot, 'package.json'), 'utf8').catch(() => ''));
    if (version === null) return;
    this.#goneTold = true;
    try {
      this.#o.onRootGone();
    } catch {
      // The owner's failure is its own; the look at the disk goes on.
    }
  }

  async #check(): Promise<Build> {
    // The time the look began: the next look, `everyMs` later, then never finds the quiet minute a moment short.
    const at = this.#o.now();
    await this.#watchRoot();
    const seen = await this.#signature();
    if (seen === this.#seen) return this.#disk;
    // Any change of these files counts, also one that leaves the build as it was: a release script moves HEAD more than once.
    this.#changedAt = at;
    const disk = await this.#read();
    this.#seen = seen;
    if (!sameBuild(disk, this.#disk)) {
      this.#disk = disk;
      const stale = !sameBuild(disk, this.#running);
      this.#staleSince = stale ? (this.#staleSince ?? this.#o.now()) : null;
      this.#newer = stale ? await this.#later(disk) : null;
    }
    return this.#disk;
  }

  /** Whether `disk` is a later build than the running one: by git history in a clone, by package.json's version without git. */
  async #later(disk: Build): Promise<boolean | null> {
    if (disk.commit || this.#running.commit) return this.#descends(disk.commit);
    const [from, to] = [parseVersion(this.#running.version), parseVersion(disk.version)];
    if (!from || !to) return null;
    const order = compareVersions(to, from);
    return order === 0 ? null : order > 0;
  }

  /** The keys that run programs switched off (src/gitSafe.ts), read once. */
  #safeEnv: Promise<Record<string, string>> | null = null;

  async #run(args: string[]) {
    this.#safeEnv ??= this.#o.gitEnv();
    return this.#o.run('git', args, { cwd: this.#o.root, timeoutMs: this.#o.gitTimeoutMs, env: { ...(await this.#safeEnv), ...GIT_ENV } });
  }

  /** git's folders for root, when root is the top of a clone (not a folder inside another repo). */
  async #gitDirs(): Promise<{ dir: string; common: string } | null> {
    const out = await this.#run(['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-dir', '--git-common-dir']);
    const [top = '', dir = '', common = ''] = out.stdout.split('\n').map((l) => l.trim());
    if (out.code !== 0 || !dir || !common) return null;
    const real = await realpath(this.#o.root).catch(() => this.#o.root);
    return top === this.#o.root || top === real ? { dir, common } : null;
  }

  /**
   * The files a pull, a commit, a switch or a version change rewrites: package.json, HEAD, the branch
   * HEAD names, packed-refs. git replaces them by renaming a new file over the old, so the inode changes too.
   */
  async #signature(): Promise<string> {
    const files = [path.join(this.#o.stableRoot, 'package.json')];
    if (this.#git) {
      const head = path.join(this.#git.dir, 'HEAD');
      files.push(head, path.join(this.#git.common, 'packed-refs'));
      const ref = /^ref: (refs\/[^\s]+)\s*$/.exec(await readFile(head, 'utf8').catch(() => ''))?.[1];
      if (ref && !ref.split('/').includes('..')) files.push(path.join(this.#git.common, ref));
    }
    const parts = await Promise.all(
      files.map((file) =>
        stat(file).then(
          (s) => `${s.ino}:${s.mtimeMs}:${s.size}`,
          () => '-',
        ),
      ),
    );
    return parts.join('|');
  }

  async #read(): Promise<Build> {
    const version = await readVersion(this.#o.stableRoot);
    if (!this.#git) return build(version, null, null);
    const head = await this.#run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']);
    const commit = head.stdout.trim();
    if (head.code !== 0 || !HASH.test(commit)) return build(version, null, null);
    return build(version, commit, await this.#ahead(version, commit));
  }

  /** Commits on top of vX.Y.Z of `version`: your own tag, or origin's. */
  async #ahead(version: string, commit: string): Promise<number | null> {
    for (const refs of TAG_REFS) {
      const counted = await this.#run(['rev-list', '--count', `${refs}/v${version}..${commit}`]);
      const n = Number(counted.stdout.trim());
      if (counted.code === 0 && Number.isInteger(n) && n >= 0) return n;
    }
    return null;
  }

  async #descends(commit: string | null): Promise<boolean | null> {
    const from = this.#running.commit;
    if (!commit || !from || commit === from) return null;
    const result = await this.#run(['merge-base', '--is-ancestor', from, commit]);
    return result.code === 0 ? true : result.code === 1 ? false : null;
  }
}
