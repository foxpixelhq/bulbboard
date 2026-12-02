// Versions and updates: which release on origin is newer than the one running, what it changes, and
// the steps that move this clone to it. docs/updates.md has the plan; docs/security-model.md says why only a
// tag on origin's main counts.
import { access, readFile, realpath, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { CLI } from './brand.ts';
import type { BuildView } from './build.ts';
import { compareVersions as compareClaudeVersions } from './claudeVersion.ts';
import type { ActionResult } from './control.ts';
import type { AppBuildView, AppResult } from './macApp.ts';
import { type InstallInfo, type InstallKind, installPrefix } from './installKind.ts';
import { managerSaid, updateCommand } from './updateCommand.ts';
import { compareVersions, inRange, nodeRange, packageVersion, parseVersion, tagVersion, versionText } from './versions.ts';
import { isRecord } from './parsers/errors.ts';
import { type Manifest, REGISTRY_HOST, REGISTRY_URL, type RegistryFetch, type Security, TAP_FORMULA_URL, TAP_HOST, fetchRegistry, judgeManifest, manifestFrom, parseFormula, parseManifest, versionUrl } from './registry.ts';
import { GIT_ENV, GIT_NO_PROGRAMS_ENV, insecureTransport } from './gitSafe.ts';
import { type Runner, type RunResult, describeFailure } from './run.ts';
import { platformFor } from './platform/index.ts';
import type { StartAtLogin } from './platform/types.ts';
import { writeAtomically } from './store.ts';
import type { TerminalInfo, TerminalRefusal, TerminalSpec } from './terminals.ts';

// ---------- versions ----------

export * from './versions.ts';

/** "0.2.0", or "0.2.0 + 53 commits" for a build 53 commits past its release tag (src/build.ts): the one name of a build, for the page, the menu bar and the log. */
export const buildLabel = (b: { version: string; ahead: number | null }): string => (b.ahead ? `${b.version} + ${b.ahead} ${b.ahead === 1 ? 'commit' : 'commits'}` : b.version);

// ---------- the restart onto a newer build on disk ----------

/** How long the files on disk stay unchanged before Bulbboard restarts onto a newer build by itself: a pull or a release script that moves HEAD more than once ends first. */
export const QUIET_MS = 60_000;
/** The record of the restarts onto a newer build, in the data folder next to UPDATE_RECORD. */
export const AUTO_RESTART_RECORD = 'auto-restart.json';

/** A build a restart by itself went to: by its commit in a clone, by its version without git. */
export interface TriedBuild {
  version: string;
  commit: string | null;
  label: string;
  at: number;
}

/** What auto-restart.json keeps: the build the last restart by itself went to, one it did not start on, and whether the next server warns about that. */
interface AutoRecord {
  tried: TriedBuild | null;
  failed: TriedBuild | null;
  warn: boolean;
}

/** The restart onto a newer build on disk, for the page's row (public/updates.js) and the menu bar. */
export interface AutoRestartView {
  /** The setting "Restart onto a newer build" (Settings, Updates) is on. */
  on: boolean;
  /** This server restarts by itself onto what is on disk now: on, the login item, a newer build, not one it did not start on before. */
  armed: boolean;
  /** While armed, what the restart waits for, one short sentence each (the disk to stay unchanged, then restartBlockers); empty when it waits for nothing. */
  waiting: string[];
  /** A build a restart by itself did not start on (remembered in the data folder): it is not restarted onto by itself again. `onDisk`: it is what the disk holds now. */
  failed: (TriedBuild & { onDisk: boolean }) | null;
  /** This server is the first to run since that failed start: the page says so, once. */
  warn: boolean;
}

/** The same build: the commit where both have one, the version where neither has. */
export const sameTried = (a: { version: string; commit: string | null }, b: { version: string; commit: string | null }): boolean =>
  a.commit || b.commit ? a.commit === b.commit : a.version === b.version;

/**
 * Whether the disk holds a build this server restarts onto by itself: the setting on, this server the login item (anywhere
 * else a restart is "restart it yourself"), the disk later than what runs (`newer` true, never false or null: another
 * branch or an unknown order is the person's call), and not a build that did not start the last time.
 */
export function autoRestartArmed(build: BuildView | null, { on, loginItem, failed }: { on: boolean; loginItem: boolean | null; failed: TriedBuild | null }): build is BuildView {
  if (!on || loginItem !== true || !build || build.staleSince === null || build.newer !== true) return false;
  return !(failed && sameTried(failed, build.disk));
}

/**
 * What BuildWatch calls after each of its own looks at the disk: the one place that arms the restart by itself (the page, the CLI
 * and the sessions have no way to). `updater` is read when the look ends, so it may be made after the watch.
 */
export const onBuildChecked =
  (updater: () => Pick<Updater, 'restartOntoNewer'>): (() => void) =>
  () =>
    void updater().restartOntoNewer();

/** How long the files on disk must still stay unchanged before that restart; 0 once they have for `quietMs`. */
export const quietLeft = (build: BuildView, now: number, quietMs: number): number => Math.max(0, (build.changedAt ?? build.staleSince ?? now) + quietMs - now);

/** Two package-lock.json texts differ in more than the project's own version (which every release sets). */
export function lockDiffers(before: string, after: string): boolean {
  const strip = (text: string): string | null => {
    try {
      const lock = JSON.parse(text) as { version?: unknown; packages?: Record<string, { version?: unknown }> };
      delete lock.version;
      if (lock.packages?.['']) delete lock.packages[''].version;
      return JSON.stringify(lock);
    } catch {
      return null;
    }
  };
  const a = strip(before);
  return a === null || a !== strip(after);
}

/**
 * `https://github.com/<owner>/<repo>` from the `repository` of this package's own package.json (a string or `{ url }`,
 * `git+https://…/repo.git` as npm writes it), the base of the GitHub Release link; null for anything else. It comes
 * from the files that run, never from the registry's answer.
 */
export function releaseBaseOf(packageJson: string): string | null {
  try {
    const json: unknown = JSON.parse(packageJson);
    const repo = isRecord(json) ? json.repository : null;
    const url = typeof repo === 'string' ? repo : isRecord(repo) && typeof repo.url === 'string' ? repo.url : null;
    const match = url === null ? null : /^(?:git\+)?https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
    return match ? `https://github.com/${match[1]}/${match[2]}` : null;
  } catch {
    return null;
  }
}

/** The version this checkout runs. */
export async function readVersion(root: string): Promise<string> {
  return packageVersion(await readFile(path.join(root, 'package.json'), 'utf8').catch(() => '')) ?? '0.0.0';
}

// ---------- changelog ----------

/** One version's part of CHANGELOG.md (Keep a Changelog): its date and its groups (Added, Fixed…). */
export interface ChangelogSection {
  /** "X.Y.Z", or "Unreleased". */
  version: string;
  date: string | null;
  groups: Array<{ name: string; items: string[] }>;
}

const SECTION = /^## \[([^\]]+)\](?:\s+-\s+(\d{4}-\d{2}-\d{2}))?\s*$/;

/** Every `## [...]` section in file order. Lines it does not know (prose, link references) are skipped. */
export function parseChangelog(text: string): ChangelogSection[] {
  const sections: ChangelogSection[] = [];
  let section: ChangelogSection | null = null;
  let items: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    const heading = SECTION.exec(line);
    if (heading) {
      section = { version: heading[1]!.trim(), date: heading[2] ?? null, groups: [] };
      sections.push(section);
      items = null;
      continue;
    }
    if (line.startsWith('## ')) {
      section = null;
      items = null;
      continue;
    }
    if (!section) continue;
    const group = /^### (.+?)\s*$/.exec(line);
    if (group) {
      items = [];
      section.groups.push({ name: group[1]!, items });
      continue;
    }
    const item = /^[-*] (.+)$/.exec(line);
    if (item && items) {
      items.push(item[1]!.trim());
      continue;
    }
    // A wrapped item goes on indented.
    const more = /^\s{2,}(\S.*)$/.exec(line);
    if (more && items?.length) items[items.length - 1] += ` ${more[1]!.trim()}`;
  }
  return sections;
}

/**
 * Whether any of these sections lists something under a Security group (the name CHANGELOG.md uses, whatever the
 * case). An empty group does not count. The one rule for "has a security fix": `npm run release` applies it to a
 * section to write bulbboard.lastSecurityFix, and a clone's check applies it to the sections an update carries.
 */
export function hasSecurityGroup(sections: ChangelogSection[]): boolean {
  return sections.some((section) => section.groups.some((group) => group.name.toLowerCase() === 'security' && group.items.length > 0));
}

/** The sections after `from` up to and including `to`, newest first. Unreleased never counts. */
export function changesBetween(text: string, from: string, to: string, max = 12): ChangelogSection[] {
  const low = parseVersion(from);
  const high = parseVersion(to);
  if (!low || !high) return [];
  return parseChangelog(text)
    .flatMap((s) => {
      const v = parseVersion(s.version);
      return v && compareVersions(v, low) > 0 && compareVersions(v, high) <= 0 ? [{ s, v }] : [];
    })
    .sort((a, b) => compareVersions(b.v, a.v))
    .slice(0, max)
    .map(({ s }) => s);
}

// ---------- the page while files change ----------

/**
 * The page files the server sends. Normally read from disk on each request; once frozen, the copies
 * read at that moment, and nothing else, until thawed or the server restarts. An update freezes them
 * before it switches the files, so the old server never hands the new page code to a browser.
 *
 * A clone also pins them when it starts (`pin`): a pull or a merge into the folder a running server
 * reads from changes the page files long before the server's own code, and a page newer than its
 * server cannot draw the state it gets. A pinned page is the copies from start, whatever happens to
 * the disk; an update's freeze keeps them and its thaw goes back to them.
 */
export class FrozenPage {
  #list: () => Promise<string[]>;
  #files: Map<string, Buffer> | null = null;
  /** The copies taken at start; null until `pin`. */
  #pinned: Map<string, Buffer> | null = null;

  constructor(list: () => Promise<string[]>) {
    this.#list = list;
  }

  get frozen(): boolean {
    return this.#files !== null;
  }

  async #copies(): Promise<Map<string, Buffer>> {
    const files = new Map<string, Buffer>();
    for (const file of await this.#list()) {
      const body = await readFile(file).catch(() => null);
      if (body) files.set(file, body);
    }
    return files;
  }

  /** Keeps the page files as they are now until the server restarts: what thaw goes back to. */
  async pin(): Promise<void> {
    this.#pinned = await this.#copies();
    this.#files = this.#pinned;
  }

  async freeze(): Promise<void> {
    // Pinned: the copies from start are already what is sent, and the disk may be newer than they are.
    if (this.#pinned) return;
    this.#files = await this.#copies();
  }

  thaw(): void {
    this.#files = this.#pinned;
  }

  read = async (file: string): Promise<Buffer | null> => {
    if (this.#files) return this.#files.get(file) ?? null;
    return readFile(file).catch(() => null);
  };
}

// ---------- updater ----------

/** What a newer version asks of Claude Code, against the one installed: a warning, never a reason to refuse. */
export interface ClaudeNeed {
  /** bulbboard.claudeCode in the manifest: the oldest Claude Code this version wants. */
  needs: string;
  /** What `claude --version` says; null when it cannot be read. */
  installed: string | null;
  /** The installed one is older than `needs`; null when that cannot be told. */
  older: boolean | null;
}

/** The newest release above the running version, as the check verified it. */
export interface Release {
  version: string;
  tag: string;
  /** `git`: found in the clone's tags; `registry`: the npm registry's `latest` (a brew or npm install, or npx). */
  source: 'git' | 'registry';
  /** The commit the tag pointed at when it was checked; the update moves to this, not to the tag name. Null for the registry's. */
  commit: string | null;
  /** The GitHub Release page of this version (the changelog before updating); null for a clone. */
  url: string | null;
  /** Claude Code against what this version asks; null when it asks nothing or the check is a git one. */
  claudeCode: ClaudeNeed | null;
  notes: ChangelogSection[];
  /**
   * Whether the update fixes a security problem, as the server knows it. `yes`: a clone's sections list something
   * under Security, or a manifest's bulbboard.lastSecurityFix is above the running version. `no`: the same sources
   * say there is none. `unknown`: a manifest that says nothing usable. The page shows the fixed word Security for
   * `yes` and never the text of the field.
   */
  security: Security;
  /** package-lock.json differs, so npm ci runs. */
  lockChanged: boolean;
  /** Something in mac/ (the app's source or its build script) differs, so the Mac app has to be rebuilt. */
  macChanged: boolean;
  /** The release's engines.node and whether the Node that runs Bulbboard is in it (null: unreadable). */
  node: { range: string; ok: boolean | null } | null;
}

/**
 * What an update changed, written before it switches the files: to disk (`npm run rollback` reads it)
 * and to the server's log, so going back does not depend on an open page.
 */
export interface UpdateRecord {
  root: string;
  from: string;
  to: string;
  /** Absent in a record from before packaging: a clone. */
  kind?: InstallKind;
  /** The commits a clone's update went between; null for a package manager's, which has none. */
  fromCommit: string | null;
  toCommit: string | null;
  /** `package`: a Homebrew or npm update run in a terminal tab (the package manager has no commits to go back to). */
  mode: 'main' | 'tag' | 'package';
  /** The commands that go back, as the page shows them; null when there is no way back (brew keeps no older versions). */
  undo: string | null;
  /** Why there is no `undo`, or what to do instead, in a sentence (package updates). */
  rollback?: string;
  /** The page showed what the update brought (package updates, once); absent until then. */
  noticeSeen?: boolean;
  at: number;
}

/** What a Homebrew or npm update brought, shown once when the page is back on the new version (docs/updates.md). */
export interface UpdatedNotice {
  from: string;
  version: string;
  /** The new package's own CHANGELOG.md, from the version that was running to this one (at most 12 sections). Plain text. */
  notes: ChangelogSection[];
  /** The GitHub Release of this version; null when the repository is not known. */
  url: string | null;
}

/** In Bulbboard's config folder, beside the token. */
export const UPDATE_RECORD = 'last-update.json';

/**
 * Release tags as origin has them now, kept apart from your own tags: every fetch prunes and
 * overwrites this namespace, so a tag deleted or moved on origin is deleted or moved here too.
 */
export const ORIGIN_TAGS = `refs/${CLI}/origin-tags`;

/** origin's main and its release tags only, each forced and pruned to what origin has now. */
export const FETCH_ORIGIN = ['fetch', '--quiet', '--prune', '--force', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main', `+refs/tags/v*:${ORIGIN_TAGS}/v*`];


/** `running`: a Homebrew or npm update runs in its terminal tab. */
export type UpdatePhase = 'saving-tabs' | 'switching' | 'installing' | 'running' | 'restarting' | 'restart-needed' | 'failed';

export interface UpdateProgress {
  phase: UpdatePhase;
  from: string;
  to: string;
  message: string;
  /** The commands that go back to the version before, should the new one not start. */
  undo: string;
  /** A restart on the files already on disk (Restart to update), not an update: no files change. */
  restart?: true;
  at: number;
}

/**
 * What the Update window says and does for this kind of install; the page draws it
 * and never builds a command itself.
 */
export interface UpdateHow {
  kind: InstallKind;
  /** "Installed by Homebrew"; null for a clone. The page adds the prefix: "(/opt/homebrew)". */
  label: string | null;
  prefix: string | null;
  /** The command the Update button runs in its terminal tab, as one line; null where there is no button. */
  command: string | null;
  /** The Update button works. For a clone: always (its own checks refuse when they must). */
  canApply: boolean;
  /** Why it does not (npx, unknown, no write access), in a sentence. */
  blocked: string | null;
  /** The command for your own terminal when the prefix is not writable. */
  sudo: string | null;
  /** The way back, in words and as the command it names. */
  rollback: string | null;
}

export interface UpdateView {
  /** The version this server runs. */
  current: string;
  root: string;
  /** How this copy was installed, and so where the newest version comes from: a clone's origin, or the npm registry. */
  install: { kind: InstallKind; prefix: string | null };
  source: 'origin' | 'registry';
  /** Whom the check asks, in words: origin, registry.npmjs.org, or Homebrew's tap and the registry. */
  asks: string;
  /** Why the registry's latest is not offered (older, not a plain X.Y.Z, needs another Node); null when nothing is refused. */
  refusal: string | null;
  how: UpdateHow;
  /** When this server started: the page tells a restarted server by it. */
  startedAt: number;
  /** The new server reattached the saved terminal tabs (true once it tried, with or without tabs). */
  tabsRestored: boolean;
  checking: boolean;
  /** When a fetch from origin was last tried, and when one last worked. */
  fetchTriedAt: number | null;
  fetchedAt: number | null;
  /** Why the last fetch did not work (offline, no access to the repo or the registry). Shown as a quiet line. */
  fetchProblem: string | null;
  /** Why this copy cannot update from the page at all (not a git clone, no origin). */
  problem: string | null;
  /** origin's URL, without any credentials in it. */
  origin: string | null;
  latest: Release | null;
  /** This server is the login item, so an update restarts it by itself; null before the first check. */
  loginItem: boolean | null;
  /** What the last Homebrew or npm update brought, until the page has shown it; null otherwise. */
  updated: UpdatedNotice | null;
  /** An upgrade outside this page removed the folder, and the restart waits because it would cut this off; null when nothing waits. */
  restartPending: string[] | null;
  /** What a restart now would cut off (src/restartBlockers.ts): the page asks before Restart to update ends it. Empty when it costs nothing. */
  restartCuts: string[];
  /** The restart onto a newer build on disk, by itself (Settings, Updates). */
  autoRestart: AutoRestartView;
  progress: UpdateProgress | null;
  /** What this server runs and what is on disk now (src/build.ts); null where nobody watches. */
  build: BuildView | null;
  /** The app in ~/Applications was built from another mac/Bulbboard.swift than this install has (src/macApp.ts): the page offers "Rebuild the app". */
  appStale: boolean;
  /** The build the page started: running, and how the last one ended. */
  appBuild: AppBuildView;
}

export interface UpdaterOptions {
  /** The clone Bulbboard runs from. */
  root: string;
  /**
   * The environment that switches off the git keys that run a program (src/gitSafe.ts: safeGitEnv, with the person's
   * credential helpers); read once. Left out, the fixed keys alone.
   */
  gitEnv?: () => Promise<Record<string, string>>;
  current: string;
  run: Runner;
  /** When fetches were tried, kept across restarts so a restart loop does not fetch every time. */
  cacheFile: string;
  uid: number;
  pid: number;
  startedAt: number;
  saveTabs: () => Promise<void>;
  tabsRestored: () => boolean;
  /** Starts a command that outlives this process (the restart), and does not wait for it. */
  detach: (command: string, args: string[]) => void;
  /** How this copy was installed (src/installKind.ts); a clone when absent. */
  install?: InstallInfo;
  /** Reads the registry's `latest` for a Homebrew or npm install (src/registry.ts). Replaceable in tests. */
  registry?: RegistryFetch;
  /** The folder the update tab runs in (the terminal manager's home): `npm prefix -g` runs there too, so a project .npmrc cannot make the two differ. */
  home?: string;
  /**
   * What a restart would cut off right now, one short sentence each; empty when none (src/main.ts). Asked before
   * the restarts nobody clicked (after an upgrade made outside this page, onto a newer build on disk): those wait until it
   * is empty. `itself`: the restart Bulbboard makes by itself, which also waits for what a person's click would not (the
   * Update window open on the page).
   */
  restartBlockers?: (by: 'person' | 'itself') => string[];
  /** How often a waiting restart looks again. */
  pendingEveryMs?: number;
  /** The setting "Restart onto a newer build" (src/settings.ts, autoRestartOn). */
  autoRestart?: () => boolean;
  /** How long the files on disk stay unchanged before that restart (QUIET_MS). */
  quietMs?: number;
  /** Where the record of those restarts goes (AUTO_RESTART_RECORD next to `recordFile` when absent). */
  autoRestartFile?: string;
  /** The "Check for updates" setting: off stops the checks that run on their own; Check now still works. */
  checkEnabled?: () => boolean;
  /** The installed Claude Code's version, for the warning when a new version asks for a newer one. */
  claudeVersion?: () => Promise<string | null>;
  /** Whether Bulbboard may write to a folder (npm's prefix): the Update button is off when it may not. */
  writable?: (dir: string) => Promise<boolean>;
  /** `https://github.com/<owner>/<repo>`, from this package's own package.json: the base of the GitHub Release link. */
  releaseBase?: string | null;
  /** Opens the update tab (src/terminals.ts); the command is fixed there. */
  openUpdateTab?: (spec: Extract<TerminalSpec, { kind: 'update' }>) => TerminalInfo | TerminalRefusal;
  /** Whose login item restarts it (src/platform/); process.platform when absent. */
  os?: NodeJS.Platform;
  /** Where the record of the last update goes (UPDATE_RECORD in the config folder). */
  recordFile: string;
  /** The server's log: server.log for the login item. */
  log: (line: string) => void;
  /** Before the files switch: the server keeps serving the page it has until it restarts. Thawed when they are back. */
  freezePage: () => Promise<void>;
  thawPage: () => void;
  /** The Node that runs Bulbboard, checked against the release's engines.node. */
  nodeVersion?: string;
  npm?: string;
  now?: () => number;
  /** Between fetches on their own; Check now fetches at most once per `manualEveryMs`. */
  fetchEveryMs?: number;
  manualEveryMs?: number;
  /** Between local checks (they fetch only when a fetch is due). */
  checkEveryMs?: number;
  /** What runs and what is on disk (src/build.ts, BuildWatch), for the view and for Restart to update. */
  build?: () => BuildView | null;
  /** The Mac app in ~/Applications against this install's source (src/macApp.ts, AppWatch); absent where there is no app to watch. */
  app?: { stale: () => boolean; build: () => AppBuildView; rebuild: () => AppResult };
  /** The first fetch waits this long after a start, so a start (or a test that runs the server) stays off the network. */
  firstFetchMs?: number;
  /** How long the page gets to show "Restarting" before the restart. */
  restartDelayMs?: number;
  timeouts?: { gitMs: number; fetchMs: number; npmMs: number };
}

const HOUR = 3_600_000;
const HASH = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** What cache/updates.json keeps: when the last fetch was tried and worked, and what the registry said (four fields). */
interface Cache {
  triedAt: number | null;
  fetchedAt: number | null;
  problem: string | null;
  registry: Manifest | null;
  /** Why the last answer was not a manifest at all (not JSON, another package, no plain version). */
  refusal: string | null;
  /** Where `registry` came from: npm's `latest` (an npm install), or Homebrew's tap and then npm (a Homebrew install). */
  from: Source;
}

/** Where a package install learns the newest version: Homebrew's tap for a Homebrew install, npm's `latest` for the rest. */
type Source = 'tap' | 'npm';

type Refusal = Extract<ActionResult, { ok: false }>;
/**
 * `fromCommit` is where the way back goes (#wayBack); `headCommit` is HEAD before the update, where a
 * failed npm ci puts the files back; `undoInstalls`: the way back needs npm ci too.
 */
type GitRelease = Release & { commit: string };
type Plan = { mode: 'main' | 'tag' | 'disk'; release: GitRelease; fromCommit: string; headCommit: string; undoInstalls: boolean };

const refuse = (code: Exclude<Refusal, { code: 'kept' }>['code'], message: string): Refusal => ({ ok: false, code, message });

/** Credentials someone put in a remote URL stay out of the page and the log. */
export const redact = (text: string): string => text.replace(/(\w+:\/\/)[^/@\s]+@/g, '$1');

export const firstLine = (result: RunResult): string =>
  redact(
    (result.stderr.split('\n').find((l) => l.trim()) ?? result.stdout.split('\n').find((l) => l.trim()) ?? result.spawnError ?? 'no output')
      .replace(/^(fatal|error): /, '')
      .trim()
      .slice(0, 240),
  );

/** A message without its closing full stop, so a sentence can go on after it. */
const clause = (text: string): string => text.replace(/[.\s]+$/, '');

/**
 * Checks origin for a newer release and moves the clone to it. One check and one update at a time.
 * Everything that touches git, npm or launchctl goes through `run`, so tests drive it with a fake.
 */
export class Updater {
  #o: UpdaterOptions &
    Required<Pick<UpdaterOptions, 'now' | 'fetchEveryMs' | 'manualEveryMs' | 'checkEveryMs' | 'firstFetchMs' | 'restartDelayMs' | 'timeouts' | 'npm' | 'nodeVersion' | 'build' | 'install' | 'openUpdateTab' | 'registry' | 'home' | 'restartBlockers' | 'pendingEveryMs' | 'checkEnabled' | 'claudeVersion' | 'writable' | 'releaseBase' | 'autoRestart' | 'quietMs' | 'autoRestartFile'>>;
  #cache: Cache = { triedAt: null, fetchedAt: null, problem: null, registry: null, refusal: null, from: 'npm' };
  #problem: string | null = null;
  #origin: string | null = null;
  #latest: Release | null = null;
  #loginItem: boolean | null = null;
  #progress: UpdateProgress | null = null;
  #checking: Promise<void> | null = null;
  #job: Promise<void> | null = null;
  #claimed = false;
  /** The registry's latest and why it is not offered; set by the check of a package install. */
  #refusal: string | null = null;
  /** The prefix of an npm install can be written to (null: not looked at yet). */
  #writable: boolean | null = null;
  /** The update tab a Homebrew or npm update runs in, until it ends. */
  #tab: { id: string; to: string; from: string; manager: 'brew' | 'npm' } | null = null;
  /** The restart after an upgrade that removed our files is tried once per server. */
  #upgradeRestarted = false;
  /** The folder went while an update ran: restart when that update has ended without restarting. */
  #upgradePending = false;
  #updated: UpdatedNotice | null = null;
  /** The restart nobody clicked that waits, which one, and what for; null when none waits. */
  #pending: { kind: 'upgrade' | 'newer'; blockers: string[]; retry: () => void } | null = null;
  #pendingTimer: NodeJS.Timeout | null = null;
  /** The restart onto a newer build is tried once per server. */
  #autoRestarted = false;
  /** From auto-restart.json at start: a build that did not start after a restart by itself, and whether this server warns about it. */
  #failed: TriedBuild | null = null;
  #warn = false;
  #timers: NodeJS.Timeout[] = [];
  /** The login item that restarts Bulbboard after an update; null where there is none. */
  #login: StartAtLogin | null;

  constructor(options: UpdaterOptions) {
    this.#o = {
      now: Date.now,
      fetchEveryMs: 6 * HOUR,
      manualEveryMs: 60_000,
      checkEveryMs: HOUR,
      firstFetchMs: 5 * 60_000,
      restartDelayMs: 1500,
      timeouts: { gitMs: 30_000, fetchMs: 60_000, npmMs: 10 * 60_000 },
      npm: 'npm',
      nodeVersion: process.versions.node,
      build: () => null,
      install: { kind: 'clone', root: options.root, stableRoot: options.root, node: null, script: null },
      registry: fetchRegistry,
      home: homedir(),
      restartBlockers: () => [],
      pendingEveryMs: 5_000,
      autoRestart: () => false,
      quietMs: QUIET_MS,
      autoRestartFile: path.join(path.dirname(options.recordFile), AUTO_RESTART_RECORD),
      checkEnabled: () => true,
      claudeVersion: async () => null,
      writable: async (dir) => access(dir, constants.W_OK).then(() => true, () => false),
      releaseBase: null,
      openUpdateTab: () => ({ code: 'failed', error: 'Bulbboard cannot open a terminal here.' }),
      ...options,
    };
    const base = this.#o.releaseBase;
    this.#o.releaseBase = base && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/.test(base) ? base : null;
    this.#login = platformFor(options.os ?? process.platform, { run: options.run, detach: options.detach, uid: options.uid }).startAtLogin;
  }

  async load(): Promise<void> {
    try {
      const saved: unknown = JSON.parse(await readFile(this.#o.cacheFile, 'utf8'));
      if (!isRecord(saved)) return;
      const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null);
      // A cache from before `from` was kept read npm's latest.
      const from: Source = saved.from === 'tap' ? 'tap' : 'npm';
      // What another source said is not this install's newest (a Homebrew install's cache from before it read the tap):
      // it is forgotten, and the next check asks at once.
      if (from !== this.#source()) return;
      this.#cache = {
        triedAt: time(saved.triedAt),
        fetchedAt: time(saved.fetchedAt),
        problem: typeof saved.problem === 'string' ? saved.problem.slice(0, 300) : null,
        registry: manifestFrom(saved.registry),
        refusal: typeof saved.refusal === 'string' ? saved.refusal.slice(0, 300) : null,
        from,
      };
    } catch {
      // Never checked yet.
    }
  }

  /** Checks the tags it has now, fetches after `firstFetchMs` if one is due, then checks every `checkEveryMs`. */
  start(): void {
    void this.loadNotice();
    void this.judgeAutoRestart();
    void this.check('local');
    const first = setTimeout(() => {
      void this.check();
      const every = setInterval(() => void this.check(), this.#o.checkEveryMs);
      every.unref();
      this.#timers.push(every);
    }, this.#o.firstFetchMs);
    first.unref();
    this.#timers.push(first);
  }

  /**
   * After a Homebrew or npm update: the sections of the new package's own CHANGELOG.md between the version that ran
   * and this one, when last-update.json says this server runs what that update installed and nobody has been shown
   * it yet. Never throws; anything unreadable is no notice.
   */
  async loadNotice(): Promise<void> {
    this.#updated = null;
    const { kind } = this.#o.install;
    if (kind !== 'homebrew' && kind !== 'npm') return;
    const record = await this.#readRecord();
    const to = record && record.mode === 'package' && record.to === this.#o.current && record.noticeSeen !== true ? record : null;
    if (!to || !parseVersion(to.from) || compareVersions(parseVersion(this.#o.current)!, parseVersion(to.from)!) <= 0) return;
    const text = await readFile(path.join(this.#o.root, 'CHANGELOG.md'), 'utf8').catch(() => '');
    const base = this.#o.releaseBase;
    this.#updated = {
      from: to.from,
      version: this.#o.current,
      notes: changesBetween(text, to.from, this.#o.current),
      url: base ? `${base}/releases/tag/v${this.#o.current}` : null,
    };
  }

  /** The page showed the notice for `version`: it is not shown again, by this server or the next one. */
  async noticeSeen(version: unknown): Promise<ActionResult> {
    if (!this.#updated || version !== this.#updated.version) return { ok: true, message: 'Nothing to mark.' };
    const record = await this.#readRecord();
    this.#updated = null;
    if (record) await writeAtomically(this.#o.recordFile, `${JSON.stringify({ ...record, noticeSeen: true }, null, 2)}\n`).catch(() => undefined);
    return { ok: true, message: 'Marked as shown.' };
  }

  async #readRecord(): Promise<UpdateRecord | null> {
    try {
      const json: unknown = JSON.parse(await readFile(this.#o.recordFile, 'utf8'));
      return isRecord(json) && typeof json.from === 'string' && typeof json.to === 'string' ? (json as unknown as UpdateRecord) : null;
    } catch {
      return null;
    }
  }

  stop(): void {
    for (const timer of this.#timers) clearTimeout(timer);
    this.#timers = [];
    if (this.#pendingTimer) clearInterval(this.#pendingTimer);
    this.#pendingTimer = null;
  }

  view(): UpdateView {
    const prefix = installPrefix(this.#o.install);
    return {
      current: this.#o.current,
      root: this.#o.root,
      install: { kind: this.#o.install.kind, prefix },
      source: this.#o.install.kind === 'clone' ? 'origin' : 'registry',
      asks: this.#o.install.kind === 'clone' ? 'origin' : this.#source() === 'tap' ? `Homebrew's tap (${TAP_HOST}) and ${REGISTRY_HOST}` : REGISTRY_HOST,
      refusal: this.#refusal,
      how: this.#how(prefix),
      startedAt: this.#o.startedAt,
      tabsRestored: this.#o.tabsRestored(),
      checking: this.#checking !== null,
      fetchTriedAt: this.#cache.triedAt,
      fetchedAt: this.#cache.fetchedAt,
      fetchProblem: this.#cache.problem,
      problem: this.#problem,
      origin: this.#origin,
      latest: this.#latest,
      loginItem: this.#loginItem,
      updated: this.#updated,
      restartPending: this.#pending?.kind === 'upgrade' ? this.#pending.blockers : null,
      restartCuts: this.#o.restartBlockers('person'),
      autoRestart: this.#autoView(),
      progress: this.#progress,
      build: this.#o.build(),
      appStale: this.#o.app?.stale() ?? false,
      appBuild: this.#o.app?.build() ?? { running: false, result: null },
    };
  }

  /** "Rebuild the app": starts the build of ~/Applications/Bulbboard.app (what `bulbboard app` does) and answers at once. */
  rebuildApp(): ActionResult {
    const app = this.#o.app;
    if (!app) return refuse('invalid', 'There is no Bulbboard app here to rebuild.');
    const started = app.rebuild();
    return started.ok ? { ok: true, message: started.message } : refuse('busy', started.message);
  }

  /**
   * `auto` fetches when `fetchEveryMs` passed since the last try, `manual` (Check now) when
   * `manualEveryMs` did, and `local` never: it reads the tags fetched before.
   */
  check(mode: 'auto' | 'manual' | 'local' = 'auto'): Promise<void> {
    // "Check for updates" off: nothing on its own reaches the network. A local check reads what is already here.
    if (mode === 'auto' && !this.#o.checkEnabled()) return Promise.resolve();
    // Check now during a check that may not fetch waits for it, then runs its own.
    if (this.#checking && mode === 'manual') return this.#checking.then(() => this.check(mode));
    this.#checking ??= this.#check(mode)
      .catch((err: unknown) => {
        this.#problem = `The update check stopped: ${err instanceof Error ? err.message : String(err)}`;
      })
      .finally(() => {
        this.#checking = null;
      });
    return this.#checking;
  }

  /** What Check now answers: the result in one line, calm when origin cannot be reached. */
  async checkNow(): Promise<ActionResult> {
    await this.check('manual');
    const v = this.view();
    if (v.problem) return { ok: true, message: v.problem };
    if (v.latest) return { ok: true, message: `Bulbboard ${v.latest.version} is available; this is ${v.current}.` };
    if (v.fetchProblem) return { ok: true, message: `Could not reach ${v.asks} to check: ${v.fetchProblem}` };
    if (v.refusal) return { ok: true, message: v.refusal };
    return { ok: true, message: `Bulbboard ${v.current} is the newest version.` };
  }

  /**
   * Starts the update to `version`, the one the page showed, after every check below. It answers
   * once the update has started; the steps show in view().progress.
   */
  async apply(version: unknown): Promise<ActionResult> {
    if (typeof version !== 'string' || !parseVersion(version)) return refuse('invalid', 'Name the version to update to, for example 0.3.0.');
    if (this.#o.install.kind !== 'clone') return this.#applyPackage(version);
    if (this.#claimed) return refuse('busy', 'An update is already running.');
    const phase = this.#progress?.phase;
    if (phase === 'restarting' || phase === 'restart-needed') {
      return refuse('busy', `The files are already on ${this.#progress!.to}. Restart Bulbboard to run it.`);
    }
    this.#claimed = true;
    try {
      const plan = await this.#plan(version);
      if ('ok' in plan) {
        this.#claimed = false;
        return plan;
      }
      const done = () => {
        this.#job = null;
        this.#claimed = false;
      };
      if (plan.mode === 'disk') {
        // The release is already in the files on disk: only the running server is behind them.
        const build = this.#o.build();
        const from = build ? buildLabel(build.running) : this.#o.current;
        const to = build ? buildLabel(build.disk) : plan.release.version;
        const message = `Restarting Bulbboard on ${to}.`;
        this.#job = this.#restartSteps(from, to, message).finally(done);
        return { ok: true, message, updating: true };
      }
      this.#job = this.#steps({ ...plan, mode: plan.mode }).finally(done);
      return { ok: true, message: `Updating to ${plan.release.version}.`, updating: true };
    } catch (err) {
      this.#claimed = false;
      throw err;
    }
  }

  /**
   * Restart to update: restarts the server on the files already on disk, the way an update ends. The tabs
   * are saved, then launchd starts the login item again; nothing in the clone changes, so there is
   * nothing to undo. Outside the login item it asks you to restart Bulbboard yourself.
   * A restart ends what restartBlockers lists (a terminal running something, a session start that has not
   * answered): it refuses with those reasons until the click says `force`, which the page sends from
   * "Restart anyway" after it showed them. This is the person's click; the restart by itself is restartOntoNewer.
   */
  async restart({ force = false }: { force?: boolean } = {}): Promise<ActionResult> {
    if (this.#claimed) return refuse('busy', 'An update is already running.');
    if (this.#progress?.phase === 'restarting') return refuse('busy', 'Bulbboard is already restarting.');
    const cuts = this.#o.restartBlockers('person');
    if (cuts.length > 0 && !force) return refuse('blocked', `A restart now would cut off: ${cuts.join('; ')}. Restart anyway, or wait until that is done.`);
    this.#claimed = true;
    const build = this.#o.build();
    const from = build ? buildLabel(build.running) : this.#o.current;
    const to = build ? buildLabel(build.disk) : this.#o.current;
    const message = `Restarting Bulbboard on ${to}.`;
    this.#job = this.#restartSteps(from, to, message).finally(() => {
      this.#job = null;
      this.#claimed = false;
    });
    return { ok: true, message, updating: true };
  }

  /** The running update, for tests; resolves at once when there is none. */
  async settled(): Promise<void> {
    await this.#job;
  }

  // ---------- Homebrew and npm installs ----------

  /** What the Update window says and does for this kind of install. */
  #how(prefix: string | null): UpdateHow {
    const { kind } = this.#o.install;
    const version = this.#latest?.version ?? null;
    const from = this.#o.current;
    const none = { prefix, command: null, canApply: false, blocked: null, sudo: null, rollback: null };
    switch (kind) {
      case 'clone':
        return { ...none, kind, label: null, prefix: null, canApply: true, rollback: 'npm run rollback' };
      case 'homebrew':
        return {
          ...none,
          kind,
          label: 'Installed by Homebrew',
          command: version ? (updateCommand({ manager: 'brew', version, bin: '/brew' })?.text ?? null) : null,
          canApply: version !== null,
          rollback: `Homebrew keeps no older versions, so an update cannot be undone with brew. Wait for a fix, or install the previous version with npm: npm i -g bulbboard@${from}`,
        };
      case 'npm': {
        const writable = this.#writable !== false;
        return {
          ...none,
          kind,
          label: 'Installed by npm',
          command: version ? (updateCommand({ manager: 'npm', version, bin: '/npm' })?.text ?? null) : null,
          canApply: version !== null && writable,
          blocked: version !== null && !writable ? `Installing needs administrator rights here: ${prefix ?? 'the npm prefix'} is not writable for you. In your own terminal: sudo npm i -g bulbboard@${version}` : null,
          sudo: version !== null && !writable ? `sudo npm i -g bulbboard@${version}` : null,
          rollback: `npm i -g bulbboard@${from}`,
        };
      }
      case 'npx':
        return { ...none, kind, label: 'Started with npx', blocked: 'This copy was started with npx, so Bulbboard does not update itself. Run npx bulbboard@latest again, or install it with Homebrew or npm.' };
      default:
        return { ...none, kind, label: 'Installed in an unknown way', blocked: 'Bulbboard cannot tell how this copy was installed, so it does not update itself. Update it the way you installed it.' };
    }
  }

  /** The version in the files a Homebrew or npm install keeps at its saved path (opt for brew), not at `root`. */
  async #diskVersion(): Promise<string | null> {
    const dir = this.#o.install.stableRoot ?? this.#o.root;
    return packageVersion(await readFile(path.join(dir, 'package.json'), 'utf8').catch(() => ''));
  }

  /**
   * The check of a Homebrew, npm, npx or unknown install: the registry's `latest`, at most every 6 hours (Check now:
   * once a minute), kept in the same cache file as a clone's fetch. One GET to registry.npmjs.org, no git; what it
   * says is judged (src/registry.ts) before it can become an offer.
   */
  async #checkRegistry(mode: 'auto' | 'manual' | 'local'): Promise<void> {
    this.#problem = null;
    this.#origin = null;
    const now = this.#o.now();
    const since = now - (this.#cache.triedAt ?? 0);
    if (mode !== 'local' && since >= (mode === 'manual' ? this.#o.manualEveryMs : this.#o.fetchEveryMs)) {
      const fetched = await this.#fetchLatest();
      this.#cache = { ...this.#cache, ...fetched, triedAt: now, fetchedAt: fetched.problem === null ? now : this.#cache.fetchedAt };
      await writeAtomically(this.#o.cacheFile, `${JSON.stringify(this.#cache)}\n`).catch(() => {});
    }
    // What was read before still counts when this read did not work.
    this.#latest = await this.#offer();
    this.#loginItem = await this.#isLoginItem();
    if (this.#o.install.kind === 'npm') this.#writable = await this.#canWrite();
  }

  /** Where this install learns the newest version: Homebrew's tap for a Homebrew install, npm's `latest` for the rest. */
  #source(): Source {
    return this.#o.install.kind === 'homebrew' ? 'tap' : 'npm';
  }

  /** One GET: the body of a 200, or a problem (the request failed, or another status). */
  async #get(url: string, who: string): Promise<{ ok: true; body: string } | { ok: false; status: number | null; problem: string }> {
    try {
      const answer = await this.#o.registry(url);
      return answer.status === 200 ? { ok: true, body: answer.body } : { ok: false, status: answer.status, problem: `${who} answered ${answer.status}` };
    } catch (err) {
      return { ok: false, status: null, problem: redact(err instanceof Error ? err.message : String(err)).slice(0, 240) };
    }
  }

  /**
   * npm's `latest`: one GET. Homebrew: the tap's formula, whose version is what `brew upgrade` can install, and only when
   * that is newer than this one, the registry's manifest of that exact version (which Node it needs, the security mark).
   * A manifest (or why there is none) when they answered; a problem, and what was read before, when they did not.
   */
  async #fetchLatest(): Promise<Pick<Cache, 'problem' | 'registry' | 'refusal' | 'from'>> {
    const from = this.#source();
    // What was read before is this source's too: load() keeps no cache of another source.
    const kept = (problem: string) => ({ problem, registry: this.#cache.registry, refusal: this.#cache.refusal, from });
    const read = (body: string, version: string | null) => {
      const parsed = parseManifest(body);
      if (!parsed.ok) return { problem: null, registry: null, refusal: parsed.reason, from };
      if (version !== null && parsed.manifest.version !== version) {
        return { problem: null, registry: null, refusal: `Homebrew's tap has ${version}, and the registry answered with ${parsed.manifest.version}, so Bulbboard does not offer it.`, from };
      }
      return { problem: null, registry: parsed.manifest, refusal: null, from };
    };
    if (from === 'npm') {
      const latest = await this.#get(REGISTRY_URL, 'the registry');
      return latest.ok ? read(latest.body, null) : kept(latest.problem);
    }
    const formula = await this.#get(TAP_FORMULA_URL, "Homebrew's tap");
    if (!formula.ok) return kept(formula.problem);
    const tap = parseFormula(formula.body);
    if (!tap.ok) return { problem: null, registry: null, refusal: tap.reason, from };
    const running = parseVersion(this.#o.current);
    if (running && compareVersions(parseVersion(tap.version)!, running) <= 0) {
      // The tap has this version or an older one: nothing to ask npm, the judgement says current (or older).
      return { problem: null, registry: { version: tap.version, node: null, claudeCode: null, lastSecurityFix: null }, refusal: null, from };
    }
    const manifest = await this.#get(versionUrl(tap.version), 'the registry');
    if (manifest.ok) return read(manifest.body, tap.version);
    if (manifest.status === 404) {
      return { problem: null, registry: null, refusal: `Homebrew's tap has ${tap.version}, and the npm registry has no ${tap.version}, so Bulbboard cannot check which Node it needs. Check again later.`, from };
    }
    return kept(manifest.problem);
  }

  /** The registry's manifest as an offer for this version and this Node; sets #refusal when it is none. */
  async #offer(): Promise<Release | null> {
    this.#refusal = this.#cache.refusal;
    const manifest = this.#cache.registry;
    if (!manifest) return null;
    const newest = this.#cache.from === 'tap' ? "Homebrew's newest" : undefined;
    const judged = judgeManifest(manifest, { current: this.#o.current, nodeVersion: this.#o.nodeVersion, newest });
    if (judged.kind === 'current') {
      this.#refusal = null;
      return null;
    }
    if (judged.kind === 'refused') {
      this.#refusal = judged.reason;
      return null;
    }
    this.#refusal = null;
    let claudeCode: ClaudeNeed | null = null;
    if (manifest.claudeCode) {
      const installed = await this.#o.claudeVersion().catch(() => null);
      claudeCode = { needs: manifest.claudeCode, installed, older: installed === null ? null : compareClaudeVersions(installed, manifest.claudeCode) < 0 };
    }
    const base = this.#o.releaseBase;
    return {
      version: manifest.version,
      tag: `v${manifest.version}`,
      source: 'registry',
      commit: null,
      url: base ? `${base}/releases/tag/v${manifest.version}` : null,
      claudeCode,
      notes: [],
      security: judged.security,
      lockChanged: false,
      macChanged: false,
      node: manifest.node === null ? null : { range: manifest.node, ok: true },
    };
  }

  /** npm can install into its prefix: the folders `npm i -g` writes (lib/node_modules and bin) are writable. */
  async #canWrite(): Promise<boolean> {
    const prefix = installPrefix(this.#o.install);
    if (!prefix) return false;
    return (await this.#o.writable(path.join(prefix, 'lib', 'node_modules'))) && (await this.#o.writable(path.join(prefix, 'bin')));
  }

  /**
   * Update on a Homebrew or npm install: opens a terminal tab whose command the server fixes (`updateCommand`:
   * exactly `brew upgrade foxpixelhq/tap/bulbboard` or `npm install -g bulbboard@X.Y.Z --no-fund --no-audit`, with
   * the version the check verified). Nothing of the request reaches the command but a version that must equal
   * the offer. The way back is written to last-update.json first; without that record no tab opens.
   */
  async #applyPackage(version: string): Promise<ActionResult> {
    if (this.#claimed) return refuse('busy', 'An update is already running.');
    const phase = this.#progress?.phase;
    if (phase === 'restarting' || phase === 'restart-needed') {
      return refuse('busy', `The files are already on ${this.#progress!.to}. Restart Bulbboard to run it.`);
    }
    this.#claimed = true;
    try {
      const release = this.#latest;
      if (!release) return this.#release(refuse('invalid', this.#refusal ?? `Bulbboard ${this.#o.current} is the newest version ${this.#source() === 'tap' ? "Homebrew's tap" : 'the registry'} has. Nothing to update.`));
      if (release.version !== version) {
        return this.#release(refuse('busy', `The newest version is now ${release.version}, not ${version}. Look at what it changes, then update.`));
      }
      const { kind } = this.#o.install;
      const prefix = installPrefix(this.#o.install);
      if (kind === 'npm') this.#writable = await this.#canWrite();
      const how = this.#how(prefix);
      if (!how.canApply) return this.#release(refuse('busy', how.blocked ?? 'Bulbboard does not update this copy from the page.'));
      const manager = kind === 'homebrew' ? 'brew' : 'npm';
      const bin = manager === 'brew' ? (prefix ? path.join(prefix, 'bin', 'brew') : null) : this.#o.npm;
      if (bin === null || !path.isAbsolute(bin)) {
        return this.#release(refuse('failed', `Bulbboard cannot tell where ${manager} is, so it cannot run it. Run ${how.command} in your own terminal.`));
      }
      if (manager === 'npm') {
        // npm installs into its own global prefix: it must be the one this copy lives in, or the update lands elsewhere.
        const asked = await this.#o.run(bin, ['prefix', '-g'], { cwd: this.#o.home, timeoutMs: this.#o.timeouts.gitMs });
        const there = asked.code === 0 ? asked.stdout.trim() : null;
        const real = async (p: string) => realpath(p).catch(() => p);
        if (there === null || (await real(there)) !== (await real(prefix ?? ''))) {
          return this.#release(refuse('busy', `npm installs into ${there ?? 'a prefix Bulbboard cannot read'}, not into ${prefix} where this copy lives. Run ${how.command} where that npm is, or update by hand.`));
        }
      }

      const record: UpdateRecord = {
        root: this.#o.root,
        from: this.#o.current,
        to: release.version,
        kind,
        fromCommit: null,
        toCommit: null,
        mode: 'package',
        undo: manager === 'npm' ? how.rollback : null,
        ...(manager === 'brew' && how.rollback ? { rollback: how.rollback } : {}),
        at: this.#o.now(),
      };
      const earlier = await readFile(this.#o.recordFile, 'utf8').catch(() => null);
      try {
        await writeAtomically(this.#o.recordFile, `${JSON.stringify(record, null, 2)}\n`);
      } catch (err) {
        return this.#release(refuse('failed', `Could not write ${this.#o.recordFile} (${err instanceof Error ? err.message : String(err)}). Nothing changed.`));
      }
      this.#o.log(`Updating Bulbboard ${record.from} to ${record.to} with ${how.command}. ${how.rollback ?? ''}`.trim());
      const opened = this.#o.openUpdateTab({ kind: 'update', label: `Update Bulbboard to ${release.version}`, manager, version: release.version, bin });
      if ('error' in opened) {
        // The record is not left saying an update ran: what was there before is put back.
        if (earlier === null) await rm(this.#o.recordFile, { force: true });
        else await writeAtomically(this.#o.recordFile, earlier).catch(() => {});
        return this.#release(refuse('failed', opened.error));
      }
      this.#tab = { id: opened.id, to: release.version, from: this.#o.current, manager };
      this.#progress = {
        phase: 'running',
        from: this.#o.current,
        to: release.version,
        message: `Running ${how.command} in the terminal tab "${opened.label}". Bulbboard restarts by itself when it finishes.`,
        undo: record.undo ?? '',
        at: this.#o.now(),
      };
      return { ok: true, message: `Running ${how.command} in a terminal tab.`, data: { terminal: opened } };
    } catch (err) {
      this.#claimed = false;
      throw err;
    }
  }

  /** Lets go of the claim an apply took and passes its refusal on. */
  #release(refusal: Refusal): Refusal {
    this.#claimed = false;
    return refusal;
  }

  /**
   * The update tab's process ended (src/terminals.ts, onEnd). Exit 0 with the new version on disk: the tabs are
   * saved and Bulbboard restarts. Anything else says what happened and lets Update be tried again. Another tab,
   * or another kind, is not this.
   */
  async updateTabEnded(info: { id: string; kind: string; exitCode: number | null; output?: string }): Promise<void> {
    const tab = this.#tab;
    if (!tab || info.kind !== 'update' || info.id !== tab.id) return;
    this.#tab = null;
    const { from, to, manager } = tab;
    const failed = async (message: string) => {
      this.#progress = { phase: 'failed', from, to, message, undo: '', at: this.#o.now() };
      this.#claimed = false;
      // The command failed after brew had already removed the folder this server runs from: a restart is still due.
      if (this.#upgradePending) await this.restartAfterUpgrade();
    };
    // Why, in the manager's own words: the line of its output that says it (src/updateCommand.ts, managerSaid).
    const line = managerSaid(info.output ?? '');
    const said = line === null ? '' : ` ${manager === 'brew' ? 'Homebrew' : 'npm'} said: "${line}".`;
    const command = this.#how(installPrefix(this.#o.install)).command ?? (manager === 'brew' ? 'brew update && brew upgrade foxpixelhq/tap/bulbboard' : `npm install -g bulbboard@${to}`);
    const ran = manager === 'brew' ? 'Homebrew' : 'npm install';
    if (info.exitCode !== 0) {
      return failed(
        `${ran} did not finish (${info.exitCode === null ? 'it was stopped' : `exit code ${info.exitCode}`}), so Bulbboard stays on ${from}.${said} ` +
          `Fix what it says, or run ${command} in your own terminal to see all of it; then Update again. The tab has its whole output.`,
      );
    }
    const disk = await this.#diskVersion();
    if (disk !== to) {
      // brew says "Warning: foxpixelhq/tap/bulbboard 1.0.3 already installed" when its tap has no newer formula.
      if (manager === 'brew' && line !== null && /already installed/i.test(line)) {
        return failed(
          `Homebrew does not have ${to} yet, so Bulbboard stays on ${disk ?? from}.${said} Its tap gets a release a little after it is out: ` +
            `press Check now in a while, and Update again once it offers ${to}.`,
        );
      }
      return failed(
        `${ran} finished, but the Bulbboard on disk is still ${disk ?? 'unreadable'}, not ${to}.${said} ` +
          (manager === 'brew' ? `Run ${command} in your own terminal to see why, then Update again.` : 'Run the command in your own terminal to see why.'),
      );
    }
    this.#job = this.#restartSteps(from, to, `Restarting Bulbboard on ${to}.`, this.#how(installPrefix(this.#o.install)).rollback ?? '').finally(() => {
      this.#job = null;
      this.#claimed = false;
    });
  }

  /**
   * The folder this server runs from is gone: `brew upgrade` (in a terminal of your own, or the page's tab before
   * its command ended) removed the old Cellar. Without a restart new terminals cannot start (spawn-helper is in the
   * removed folder) and the page files answer 404, so the tabs are saved and Bulbboard restarts on the files the
   * saved path leads to. Once per server, and never over an update or restart that is already running.
   */
  async restartAfterUpgrade(): Promise<void> {
    if (this.#upgradeRestarted) return;
    if (this.#claimed) {
      this.#upgradePending = true;
      return;
    }
    if (!this.#whenFree('upgrade', () => void this.restartAfterUpgrade())) return;
    this.#upgradeRestarted = true;
    this.#claimed = true;
    const from = this.#o.current;
    // The job starts here, reading the version on disk included: a caller that does not wait for this call
    // (onRootGone in src/main.ts) and then waits for settled() must find it under way, not yet to come.
    this.#job = (async () => {
      const to = (await this.#diskVersion()) ?? from;
      this.#o.log(`The folder Bulbboard ${from} runs from is gone; restarting on ${to}.`);
      await this.#restartSteps(from, to, `Bulbboard was updated outside this page: the folder it ran from is gone. Restarting on ${to}.`);
    })().finally(() => {
      this.#job = null;
      this.#claimed = false;
    });
  }

  /**
   * The wait both restarts nobody clicked share (after brew removed the folder, onto a newer build): true when nothing in
   * restartBlockers would be cut off now. Otherwise it keeps what would be (the row on the page says it) and calls
   * `retry` every `pendingEveryMs` until then. The upgrade's restart takes the wait over from the other one.
   */
  #whenFree(kind: 'upgrade' | 'newer', retry: () => void): boolean {
    const blockers = this.#o.restartBlockers('itself');
    if (blockers.length === 0) {
      this.#stopWaiting();
      return true;
    }
    this.#pending = { kind, blockers, retry };
    this.#pendingTimer ??= setInterval(() => this.#pending?.retry(), this.#o.pendingEveryMs);
    this.#pendingTimer.unref();
    return false;
  }

  /** No restart waits any more (or only not `kind`'s, when it is given and the waiting one is another). */
  #stopWaiting(kind?: 'upgrade' | 'newer'): void {
    if (kind && this.#pending?.kind !== kind) return;
    if (this.#pendingTimer) clearInterval(this.#pendingTimer);
    this.#pendingTimer = null;
    this.#pending = null;
  }

  /**
   * After each look at the disk (src/build.ts, onChecked) and while it waits: with the setting on and this server the login
   * item, a newer build on disk ends in a restart onto it once the files have stayed unchanged for `quietMs` and nothing
   * in restartBlockers would be cut off. Once per server; a build that did not start after the last such restart is not
   * restarted onto again (auto-restart.json, judgeAutoRestart). Never over an update, a restart or the upgrade's own restart.
   */
  async restartOntoNewer(): Promise<void> {
    if (this.#autoRestarted || this.#upgradeRestarted || this.#upgradePending || this.#claimed || this.#pending?.kind === 'upgrade') return;
    const build = this.#o.build();
    if (!autoRestartArmed(build, { on: this.#o.autoRestart(), loginItem: this.#loginItem, failed: this.#failed }) || quietLeft(build, this.#o.now(), this.#o.quietMs) > 0) {
      // Not (or not yet) due: what the next look at the disk asks again.
      this.#stopWaiting('newer');
      return;
    }
    if (!this.#whenFree('newer', () => void this.restartOntoNewer())) return;
    this.#claimed = true;
    if (!(await this.#isLoginItem())) {
      this.#loginItem = false;
      this.#claimed = false;
      return;
    }
    this.#autoRestarted = true;
    const from = build.running.label;
    const to = build.disk;
    this.#job = (async () => {
      const record: AutoRecord = { tried: { version: to.version, commit: to.commit, label: to.label, at: this.#o.now() }, failed: this.#failed, warn: false };
      await writeAtomically(this.#o.autoRestartFile, `${JSON.stringify(record, null, 2)}\n`).catch(() => undefined);
      this.#o.log(`Bulbboard ${from} restarts by itself on the newer build on disk, ${to.label}${to.commit ? ` (${to.commit})` : ''}: the setting "Restart onto a newer build" is on.`);
      await this.#restartSteps(from, to.label, `The Bulbboard on disk is newer. Restarting on ${to.label}.`);
    })().finally(() => {
      this.#job = null;
      this.#claimed = false;
    });
  }

  /**
   * Once, as this server starts: did the last restart by itself start? A server on the build it tried says yes (the record
   * forgets it); any other build means that one did not start, and it is kept as failed, so no restart by itself goes to
   * it again, and this server (only this one) warns on the page. A failed build that runs now has started after all.
   */
  async judgeAutoRestart(): Promise<void> {
    let saved: unknown;
    try {
      saved = JSON.parse(await readFile(this.#o.autoRestartFile, 'utf8'));
    } catch {
      return;
    }
    const tried = (v: unknown): TriedBuild | null =>
      isRecord(v) && typeof v.version === 'string' && (typeof v.commit === 'string' || v.commit === null) && typeof v.label === 'string' && typeof v.at === 'number'
        ? { version: v.version, commit: v.commit, label: v.label, at: v.at }
        : null;
    const record: AutoRecord = isRecord(saved) ? { tried: tried(saved.tried), failed: tried(saved.failed), warn: saved.warn === true } : { tried: null, failed: null, warn: false };
    const running = this.#o.build()?.running ?? { version: this.#o.current, commit: null };
    if (record.tried && !sameTried(record.tried, running)) {
      this.#o.log(`Bulbboard did not start on ${record.tried.label}${record.tried.commit ? ` (${record.tried.commit})` : ''} after it restarted onto it by itself; it runs ${this.#o.build()?.running.label ?? this.#o.current} now and does not restart onto that build by itself again.`);
      record.failed = record.tried;
      record.warn = true;
    }
    record.tried = null;
    if (record.failed && sameTried(record.failed, running)) record.failed = null;
    this.#failed = record.failed;
    this.#warn = record.warn;
    // Only this server warns: the record keeps the failed build, not the warning.
    const next: AutoRecord = { tried: null, failed: record.failed, warn: false };
    await (next.failed ? writeAtomically(this.#o.autoRestartFile, `${JSON.stringify(next, null, 2)}\n`) : rm(this.#o.autoRestartFile, { force: true })).catch(() => undefined);
  }

  #autoView(): AutoRestartView {
    const build = this.#o.build();
    const on = this.#o.autoRestart();
    const armed = autoRestartArmed(build, { on, loginItem: this.#loginItem, failed: this.#failed });
    const failed = this.#failed && { ...this.#failed, onDisk: build !== null && build.staleSince !== null && sameTried(this.#failed, build.disk) };
    const left = armed ? quietLeft(build, this.#o.now(), this.#o.quietMs) : 0;
    const waiting =
      !armed || this.#autoRestarted
        ? []
        : left > 0
          ? [`the files on disk changed less than ${Math.round(this.#o.quietMs / 1000)} seconds ago`]
          : this.#pending?.kind === 'newer'
            ? this.#pending.blockers
            : [];
    return { on, armed, waiting, failed, warn: this.#warn };
  }

  // ---------- checking ----------

  /** The keys that run programs switched off (src/gitSafe.ts), read once; the person's credential helpers kept for a fetch. */
  #safeEnv: Promise<Record<string, string>> | null = null;

  async #git(args: string[], timeoutMs = this.#o.timeouts.gitMs): Promise<RunResult> {
    this.#safeEnv ??= this.#o.gitEnv?.() ?? Promise.resolve({ ...GIT_NO_PROGRAMS_ENV });
    return this.#o.run('git', args, { cwd: this.#o.root, timeoutMs, env: { ...(await this.#safeEnv), ...GIT_ENV } });
  }

  async #check(mode: 'auto' | 'manual' | 'local'): Promise<void> {
    if (this.#o.install.kind !== 'clone') return this.#checkRegistry(mode);
    if (!(await this.#clone())) {
      this.#latest = null;
      return;
    }
    const now = this.#o.now();
    const since = now - (this.#cache.triedAt ?? 0);
    if (mode !== 'local' && since >= (mode === 'manual' ? this.#o.manualEveryMs : this.#o.fetchEveryMs)) {
      const fetched = await this.#git(FETCH_ORIGIN, this.#o.timeouts.fetchMs);
      this.#cache = {
        ...this.#cache,
        ...(fetched.code === 0
          ? { triedAt: now, fetchedAt: now, problem: null }
          : { triedAt: now, fetchedAt: this.#cache.fetchedAt, problem: fetched.timedOut ? 'origin did not answer in time.' : firstLine(fetched) }),
      };
      await writeAtomically(this.#o.cacheFile, `${JSON.stringify(this.#cache)}\n`).catch(() => {});
    }
    // What was fetched before still counts when this fetch did not work.
    this.#latest = await this.#findLatest();
    this.#loginItem = await this.#isLoginItem();
  }

  /** Whether the folder Bulbboard runs from is a clone of its own with an origin; sets #problem. */
  async #clone(): Promise<boolean> {
    const top = await this.#git(['rev-parse', '--show-toplevel']);
    if (top.spawnError) {
      this.#problem = `git did not run (${top.spawnError}), so Bulbboard cannot look for updates.`;
      return false;
    }
    if (top.code !== 0) {
      this.#problem = 'Bulbboard does not run from a git clone, so it cannot update itself. Get the new version by hand.';
      return false;
    }
    const folder = top.stdout.trim();
    const real = await realpath(this.#o.root).catch(() => this.#o.root);
    if (folder !== this.#o.root && folder !== real) {
      this.#problem = `Bulbboard runs inside another repo (${folder}), so it does not update itself.`;
      return false;
    }
    const origin = await this.#git(['remote', 'get-url', 'origin']);
    if (origin.code !== 0 || origin.stdout.trim() === '') {
      this.#problem = 'This clone has no origin remote to update from.';
      return false;
    }
    this.#origin = redact(origin.stdout.trim());
    const scheme = insecureTransport(origin.stdout.trim());
    if (scheme) {
      this.#problem = `origin is reached over ${scheme}://, which has no authentication: anyone on the way could hand over another release. Bulbboard updates only over https, ssh or a local path; point origin at one of those to update from here.`;
      return false;
    }
    this.#problem = null;
    return true;
  }

  /** The commit is on origin's main, so it was released from there and not from a fork or a branch. */
  async #onOriginMain(commit: string): Promise<boolean> {
    return (await this.#git(['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main'])).code === 0;
  }

  /** The newest vX.Y.Z tag above the running version that is on origin's main and says so in package.json. */
  async #findLatest(): Promise<GitRelease | null> {
    const current = parseVersion(this.#o.current);
    if (!current) return null;
    const refs = await this.#git(['for-each-ref', '--format=%(refname:strip=3)%09%(objectname)%09%(*objectname)', `${ORIGIN_TAGS}/v*`]);
    if (refs.code !== 0) return null;
    const candidates = refs.stdout
      .split('\n')
      .flatMap((line) => {
        const [tag = '', object = '', peeled = ''] = line.split('\t');
        const version = tagVersion(tag);
        const commit = peeled || object;
        return version && HASH.test(commit) && compareVersions(version, current) > 0 ? [{ tag, version, commit }] : [];
      })
      .sort((a, b) => compareVersions(b.version, a.version));
    for (const { tag, version, commit } of candidates.slice(0, 20)) {
      if (!(await this.#onOriginMain(commit))) continue;
      const pkg = await this.#git(['show', `${commit}:package.json`]);
      if (pkg.code !== 0 || packageVersion(pkg.stdout) !== versionText(version)) continue;
      const range = nodeRange(pkg.stdout);
      const changelog = await this.#git(['show', `${commit}:CHANGELOG.md`]);
      const diff = await this.#git(['diff', '--name-only', 'HEAD', commit]);
      const files = diff.code === 0 ? diff.stdout.split('\n').filter(Boolean) : null;
      // Every release sets the version in the lock file; only a change to the dependencies needs npm ci.
      let lockChanged = files === null || files.includes('package-lock.json');
      if (files !== null && lockChanged) {
        const [before, after] = await Promise.all([this.#git(['show', 'HEAD:package-lock.json']), this.#git(['show', `${commit}:package-lock.json`])]);
        lockChanged = before.code !== 0 || after.code !== 0 || lockDiffers(before.stdout, after.stdout);
      }
      const notes = changelog.code === 0 ? changesBetween(changelog.stdout, this.#o.current, versionText(version)) : [];
      return {
        version: versionText(version),
        tag,
        source: 'git',
        commit,
        url: null,
        claudeCode: null,
        notes,
        // As the lamp read the notes before: a changelog git cannot show has no Security group to mark.
        security: hasSecurityGroup(notes) ? 'yes' : 'no',
        // When git cannot say, npm ci runs and the Mac app note shows: both are safe.
        lockChanged,
        macChanged: files === null || files.some((f) => f.startsWith('mac/')),
        node: range === null ? null : { range, ok: inRange(this.#o.nodeVersion, range) },
      };
    }
    return null;
  }

  /** The service manager (launchd, systemd) runs this very process as the login item. */
  async #isLoginItem(): Promise<boolean> {
    if (!this.#login) return false;
    const service = await this.#login.service(this.#o.timeouts.gitMs);
    return service.loaded && service.pid === this.#o.pid;
  }

  // ---------- updating ----------

  /** Every reason not to update, checked again now: the page may have shown an old check. */
  async #plan(version: string): Promise<Plan | Refusal> {
    if (!(await this.#clone())) return refuse('invalid', this.#problem!);
    const release = await this.#findLatest();
    this.#latest = release;
    if (!release) return refuse('invalid', `Bulbboard ${this.#o.current} is the newest version on origin's main. Nothing to update.`);
    if (release.version !== version) {
      return refuse('busy', `The newest version is now ${release.version}, not ${version}. Look at what it changes, then update.`);
    }
    if (release.node && release.node.ok !== true) {
      return refuse(
        'busy',
        release.node.ok === false
          ? `Bulbboard ${release.version} needs Node ${release.node.range}, and this one runs on Node ${this.#o.nodeVersion}. Update Node and restart Bulbboard, then update.`
          : `Bulbboard cannot tell whether Node ${this.#o.nodeVersion} fits what ${release.version} asks for (${release.node.range}). Update by hand.`,
      );
    }
    const status = await this.#git(['status', '--porcelain', '--untracked-files=no']);
    if (status.code !== 0) return refuse('failed', `git status did not work: ${firstLine(status)}`);
    const changed = status.stdout.split('\n').filter((l) => l.trim()).map((l) => l.slice(3));
    if (changed.length) {
      const named = `${changed.slice(0, 4).join(', ')}${changed.length > 4 ? ` and ${changed.length - 4} more` : ''}`;
      return refuse('busy', `The clone at ${this.#o.root} has uncommitted changes (${named}). Commit or stash them, then update.`);
    }
    const head = await this.#git(['rev-parse', 'HEAD']);
    const headCommit = head.stdout.trim();
    if (head.code !== 0 || !HASH.test(headCommit)) return refuse('failed', `git rev-parse HEAD did not work: ${firstLine(head)}`);

    const branch = await this.#git(['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (branch.code === 0) {
      const name = branch.stdout.trim();
      if (name !== 'main') return refuse('busy', `The clone is on branch ${name}, not main. Switch it to main (git switch main) to update from the page.`);
      const ahead = await this.#git(['merge-base', '--is-ancestor', 'HEAD', release.commit]);
      if (ahead.code === 1) {
        // main is not behind the release. When the release is in main's history and everything is pushed,
        // the files on disk already contain it (the commits after it were not released): no move is needed.
        const inHistory = await this.#git(['merge-base', '--is-ancestor', release.commit, 'HEAD']);
        if (inHistory.code !== 0 && inHistory.code !== 1) return refuse('failed', `git merge-base did not work: ${firstLine(inHistory)}`);
        if (inHistory.code === 1) {
          return refuse(
            'busy',
            `main has diverged from ${release.tag}: ${release.tag} is not in its history, so main cannot move to it without a merge. Merge it by hand, or update by hand.`,
          );
        }
        if (!(await this.#onOriginMain(headCommit))) {
          return refuse('busy', `main has commits that are not pushed to origin/main yet. Push them and release them, or update by hand.`);
        }
        return { mode: 'disk', release, headCommit, fromCommit: headCommit, undoInstalls: false };
      }
      if (ahead.code !== 0) return refuse('failed', `git merge-base did not work: ${firstLine(ahead)}`);
      return { mode: 'main', release, headCommit, ...(await this.#wayBack(headCommit, release)) };
    }
    // Detached: only at a release tag on origin's main, as git checkout vX.Y.Z leaves it.
    const at = await this.#git(['for-each-ref', '--points-at', 'HEAD', '--format=%(refname:strip=3)', `${ORIGIN_TAGS}/v*`]);
    const onTag = at.code === 0 && at.stdout.split('\n').some((t) => tagVersion(t.trim()));
    if (!onTag || !(await this.#onOriginMain(headCommit))) {
      return refuse('busy', `The clone is detached at ${headCommit.slice(0, 12)}, not at a release tag. Switch it to main (git switch main) to update from the page.`);
    }
    return { mode: 'tag', release, headCommit, ...(await this.#wayBack(headCommit, release)) };
  }

  /**
   * Where the way back goes: the commit this server started on, the version that runs and is known to
   * start, when it is in HEAD's history. A pull or a merge on the clone may have moved HEAD on since;
   * going back to HEAD would then go back to files that never ran, or to nothing when HEAD is already the
   * release. Otherwise (no clone at start, another branch) HEAD. npm ci belongs to the way back when the
   * lock file differs between there and the release.
   */
  async #wayBack(head: string, release: GitRelease): Promise<{ fromCommit: string; undoInstalls: boolean }> {
    const started = this.#o.build()?.running.commit ?? null;
    const fromHead = { fromCommit: head, undoInstalls: release.lockChanged };
    if (!started || started === head || !HASH.test(started)) return fromHead;
    if ((await this.#git(['merge-base', '--is-ancestor', started, head])).code !== 0) return fromHead;
    const [before, after] = await Promise.all([this.#git(['show', `${started}:package-lock.json`]), this.#git(['show', `${release.commit}:package-lock.json`])]);
    return { fromCommit: started, undoInstalls: before.code !== 0 || after.code !== 0 || lockDiffers(before.stdout, after.stdout) };
  }

  async #restartSteps(from: string, to: string, message: string, undo = ''): Promise<void> {
    const step = (phase: UpdatePhase, text: string) => {
      this.#progress = { phase, from, to, message: text, undo, restart: true, at: this.#o.now() };
    };
    try {
      step('saving-tabs', 'Saving the open terminal tabs.');
      await this.#o.saveTabs();
      if (await this.#isLoginItem()) {
        step('restarting', message);
        await new Promise((resolve) => setTimeout(resolve, this.#o.restartDelayMs));
        this.#o.log(`Restarting Bulbboard ${from} on the files on disk, ${to}.`);
        this.#login!.restartDetached();
        return;
      }
      step(
        'restart-needed',
        this.#o.install.kind === 'clone'
          ? 'Bulbboard does not run as the login item here, so restart it yourself: press Ctrl+C where npm start runs and start it again, or quit the Mac app and open it again.'
          : 'Bulbboard does not run as the login item here, so restart it yourself: press Ctrl+C where it runs and start bulbboard serve again, or quit the Mac app and open it again.',
      );
    } catch (err) {
      step('failed', `The restart stopped:${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async #steps({ mode, release, fromCommit, headCommit, undoInstalls }: Plan & { mode: 'main' | 'tag' }): Promise<void> {
    const { root, timeouts } = this.#o;
    const quoted = `'${root.replaceAll("'", "'\\''")}'`;
    const back = mode === 'main' ? `git -C ${quoted} reset --keep ${fromCommit}` : `git -C ${quoted} checkout --detach ${fromCommit}`;
    const undo = undoInstalls ? `${back} && (cd ${quoted} && npm ci)` : back;
    const step = (phase: UpdatePhase, message: string) => {
      this.#progress = { phase, from: this.#o.current, to: release.version, message, undo, at: this.#o.now() };
    };
    try {
      step('saving-tabs', 'Saving the open terminal tabs.');
      await this.#o.saveTabs();

      step('switching', mode === 'main' ? `Moving main to ${release.tag}.` : `Checking out ${release.tag}.`);
      // The way back goes to disk and to the log before anything changes.
      const record: UpdateRecord = { root, from: this.#o.current, to: release.version, fromCommit, toCommit: release.commit, mode, undo, at: this.#o.now() };
      try {
        await writeAtomically(this.#o.recordFile, `${JSON.stringify(record, null, 2)}\n`);
      } catch (err) {
        return step('failed', `Could not write ${this.#o.recordFile} (${err instanceof Error ? err.message : String(err)}). Nothing changed: Bulbboard stays on ${this.#o.current}.`);
      }
      this.#o.log(`Updating Bulbboard ${record.from} (${fromCommit}) to ${record.to} (${release.commit}). To go back: npm run rollback, or ${undo}`);
      await this.#o.freezePage();
      const moved = await this.#git(mode === 'main' ? ['merge', '--ff-only', '--quiet', release.commit] : ['checkout', '--quiet', '--detach', release.commit]);
      if (moved.code !== 0) {
        this.#o.thawPage();
        return step('failed', `${clause(describeFailure('git', moved, timeouts.gitMs))}. Nothing changed: Bulbboard stays on ${this.#o.current}.`);
      }

      if (release.lockChanged) {
        step('installing', 'Installing the dependencies of the new version (npm ci). Terminals cannot open until it is done.');
        const installed = await this.#o.run(this.#o.npm, ['ci'], { cwd: root, timeoutMs: timeouts.npmMs });
        if (installed.code !== 0) {
          const failed = clause(describeFailure('npm ci', installed, timeouts.npmMs));
          // Back to where the files were before this update: then it changed nothing.
          const reverted = await this.#git(mode === 'main' ? ['reset', '--quiet', '--keep', headCommit] : ['checkout', '--quiet', '--detach', headCommit]);
          if (reverted.code !== 0) {
            return step('failed', `${failed}. Going back did not work either (${firstLine(reverted)}). Run ${undo} before Bulbboard restarts.`);
          }
          this.#o.thawPage();
          const reinstalled = await this.#o.run(this.#o.npm, ['ci'], { cwd: root, timeoutMs: timeouts.npmMs });
          this.#o.log(`The update to ${release.version} went back to ${this.#o.current}: ${failed}.`);
          return step(
            'failed',
            reinstalled.code === 0
              ? `${failed}. The code and its dependencies are back on ${this.#o.current}, which keeps running.`
              : `${failed}. The code is back on ${this.#o.current}, but npm ci did not finish for it either: run npm ci in ${root} before Bulbboard restarts.`,
          );
        }
      }

      if (await this.#isLoginItem()) {
        step('restarting', `Restarting Bulbboard on ${release.version}.`);
        await new Promise((resolve) => setTimeout(resolve, this.#o.restartDelayMs));
        this.#login!.restartDetached();
        return;
      }
      step(
        'restart-needed',
        `The files are on ${release.version}. Restart Bulbboard to run it: press Ctrl+C where npm start runs and start it again, or quit the Mac app and open it again.`,
      );
    } catch (err) {
      step('failed', `The update stopped: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
