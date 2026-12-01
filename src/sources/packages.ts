import { rmSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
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
  /**
   * The person's own npm config files (ownNpmConfigFiles), found once. Each check gives npm these, with every `${NAME}`
   * in them that the server's environment sets written out in a private copy, since npm itself runs in a small
   * environment without those variables. Absent: npm reads its defaults, and a `${NAME}` in them stays unresolved.
   */
  configFiles?: () => Promise<NpmConfigFiles>;
}

/** Where the person's own npm keeps its config, as `npm config get userconfig globalconfig` gives it. */
export interface NpmConfigFiles {
  userconfig?: string;
  globalconfig?: string;
  /** Whether that npm reads `${NAME?}` (npmRefs); a newer npm's rules when unknown. */
  optionalRefs?: boolean;
}

/** An unset variable npm is asked to read as `${…?}`: a newer npm gives "", an older one the text as written. */
const OPTIONAL_PROBE = '${BULBBOARD_NPM_OPTIONAL_PROBE?}';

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

/**
 * The config files of the person's own npm outside any repo (`npm config get userconfig globalconfig` run in `home`,
 * with the server's environment, as ownNpmRegistry), and whether that npm reads `${NAME?}`: the same call reads
 * `heading` given as OPTIONAL_PROBE. `~/.npmrc` alone when npm gives no absolute path for either file.
 */
export async function ownNpmConfigFiles(runner: Runner, home: string, timeoutMs = 20_000): Promise<NpmConfigFiles> {
  const result = await runner('npm', ['config', 'get', 'userconfig', 'globalconfig', 'heading', `--heading=${OPTIONAL_PROBE}`], { cwd: home, timeoutMs, env: { npm_config_update_notifier: 'false' } });
  const files: NpmConfigFiles = {};
  if (result.spawnError === null && !result.timedOut && result.code === 0) {
    for (const line of result.stdout.split('\n')) {
      const match = /^(userconfig|globalconfig)=(\/.*)$/.exec(line.trim());
      if (match) files[match[1] as 'userconfig' | 'globalconfig'] = match[2]!;
      const probe = /^heading=(.*)$/.exec(line.trim());
      if (probe) files.optionalRefs = probe[1] === '';
    }
  }
  if (files.userconfig === undefined && files.globalconfig === undefined) {
    const why = result.spawnError ?? (result.timedOut ? `timed out after ${timeoutMs} ms` : `exited with code ${result.code}`);
    log('packages', `the config files of your own npm could not be found (npm config get: ${why}); npm outdated reads ~/.npmrc until Bulbboard restarts.`);
    return { userconfig: path.join(home, '.npmrc') };
  }
  return files;
}

// npm's own `${NAME}`, an odd number of backslashes before it keeping it as text: @npmcli/config lib/env-replace.js,
// applied to each key and value after the ini parse. A newer npm also reads `${NAME?}`, empty when NAME is unset; an
// older one (the npm Node 24.3.0 bundles, or npm 10) reads it as a variable named "NAME?", so it stays as written.
const ENV_REF_OPTIONAL = /(?<!\\)(\\*)\$\{([^${}?]+)(\?)?\}/g;
const ENV_REF_PLAIN = /(?<!\\)(\\*)\$\{([^${}]+)\}/g;

/** How the npm in use reads `${NAME}` (npmRefs): what it makes of it, and how to write a text it leaves as it is. */
export interface NpmRefs {
  /** What npm makes of `${NAME}` in `text` with `env`; the values it took from `env` go to `used`. */
  replace(text: string, env: NodeJS.ProcessEnv, used: string[]): string;
  /** `text` such that npm's own replace gives it back unchanged: written out once, a value is not looked up again. */
  literal(text: string): string;
}

/** The `${NAME}` rules of an npm that reads `${NAME?}` (`optional`), or of one that does not. */
export function npmRefs(optional: boolean): NpmRefs {
  const refs = optional ? ENV_REF_OPTIONAL : ENV_REF_PLAIN;
  return {
    replace: (text, env, used) =>
      text.replace(refs, (ref: string, esc: string, name: string, modifier: unknown) => {
        if (esc.length % 2 === 1) return ref.slice((esc.length + 1) / 2);
        const value = env[name];
        if (value !== undefined) used.push(value);
        return esc.slice(esc.length / 2) + (value ?? (modifier === '?' ? '' : `\${${name}}`));
      }),
    literal: (text) => text.replace(refs, (ref: string, esc: string) => `${esc}${esc}\\${ref.slice(esc.length)}`),
  };
}

// The ini package npm reads its config with (decode, unsafe): one `key = value` per line, a quoted part read as JSON.
const INI_ENTRY = /^([^=]+)(=(.*))?$/;
const INI_SKIPPED = /^\s*$|^\s*[;#]|^\[[^\]]*\]\s*$/;

/** ini's unsafe: null when a quoted part reads as something other than text (a number, say), which holds no `${NAME}`. */
function iniUnsafe(raw: string): string | null {
  const text = raw.trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    const quoted = text.startsWith("'") ? text.slice(1, -1) : text;
    try {
      const parsed: unknown = JSON.parse(quoted);
      return typeof parsed === 'string' ? parsed : null;
    } catch {
      return quoted;
    }
  }
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === ';' || c === '#') break;
    if (c === '\\' && i + 1 < text.length) {
      const next = text[++i]!;
      out += '\\;#'.includes(next) ? next : `\\${next}`;
    } else out += c;
  }
  return out.trim();
}

/** A `key = value` line as ini reads it (value null for a bare key); null for any other line, left to npm as it is. */
function iniEntry(line: string): { key: string; value: string | null } | null {
  if (INI_SKIPPED.test(line)) return null;
  const match = INI_ENTRY.exec(line);
  if (!match) return null;
  const key = iniUnsafe(match[1]!);
  const value = match[2] === undefined ? null : iniUnsafe(match[3]!);
  return key === null || (match[2] !== undefined && value === null) ? null : { key, value };
}

/**
 * The person's own npm config `text` with each `${NAME}` that `env` sets written out, as npm would read it with that
 * environment: an entry that names one is rewritten as a quoted key and value, every other line is kept as it is, and a
 * `${NAME}` that `env` leaves unset stays as npm leaves it. `text` null when nothing was set; `values` are what was put in.
 */
export function resolveNpmConfig(text: string, env: NodeJS.ProcessEnv, refs: NpmRefs = npmRefs(true)): { text: string | null; values: string[] } {
  const values: string[] = [];
  let changed = false;
  const lines = text.split(/(\r\n|\r|\n)/).map((line, i) => {
    const entry = i % 2 === 0 ? iniEntry(line) : null;
    if (entry === null) return line;
    const used: string[] = [];
    const key = refs.literal(refs.replace(entry.key, env, used));
    const value = entry.value === null ? null : refs.literal(refs.replace(entry.value, env, used));
    if (used.length === 0) return line;
    const rewritten = value === null ? JSON.stringify(key) : `${JSON.stringify(key)}=${JSON.stringify(value)}`;
    // A value npm's ini cannot carry on one line (a key with `=`, a line separator) is left to npm, unresolved.
    const back = iniEntry(rewritten);
    if (back === null || back.key !== key || back.value !== value) return line;
    values.push(...used);
    changed = true;
    return rewritten;
  });
  return { text: changed ? lines.join('') : null, values };
}

/** The settings that decide where npm's requests go and which TLS certificates it trusts: pinned to the person's own. */
const NETWORK_KEYS = ['proxy', 'https-proxy', 'noproxy', 'strict-ssl', 'ca', 'cafile'] as const;
type NetworkKey = (typeof NETWORK_KEYS)[number];
type NetworkSettings = Partial<Record<NetworkKey, string[]>>;

/**
 * The network settings of the person's own npm: their global then user config (top level, `${NAME}` read from `env`,
 * a `key[]` line adding to a list), then the `npm_config_*` of `env` itself, each layer replacing a key of the one before.
 */
function ownNetworkSettings(texts: Array<string | undefined>, env: NodeJS.ProcessEnv, refs: NpmRefs): NetworkSettings {
  const settings: NetworkSettings = {};
  const isNetworkKey = (key: string): key is NetworkKey => (NETWORK_KEYS as readonly string[]).includes(key);
  for (const text of texts) {
    if (text === undefined) continue;
    const layer: NetworkSettings = {};
    const lists = new Set<NetworkKey>();
    for (const line of text.split(/[\r\n]+/)) {
      if (/^\[[^\]]*\]\s*$/.test(line)) break; // what follows a [section] is not a top-level setting
      const entry = iniEntry(line);
      if (entry === null) continue;
      const raw = refs.replace(entry.key, env, []);
      const key = raw.length > 2 && raw.endsWith('[]') ? raw.slice(0, -2) : raw;
      if (!isNetworkKey(key)) continue;
      const value = entry.value === null ? 'true' : refs.replace(entry.value, env, []);
      // ini: a `key[]` line makes a list (keeping a value set before), and a plain line adds to a list once there is one.
      if (key !== raw) lists.add(key);
      layer[key] = lists.has(key) ? [...(layer[key] ?? []), value] : [value];
    }
    Object.assign(settings, layer);
  }
  // npm's loadEnv: npm_config_https_proxy and NPM_CONFIG_HTTPS_PROXY are https-proxy; an empty value is skipped.
  for (const [name, value] of Object.entries(env)) {
    if (!/^npm_config_/i.test(name) || !value) continue;
    const key = name.slice('npm_config_'.length).replace(/(?!^)_/g, '-').toLowerCase();
    if (isNetworkKey(key)) settings[key] = key === 'ca' ? value.split('\n\n') : [value];
  }
  return settings;
}

const isUnset = (values: string[] | undefined): boolean => values === undefined || values.every((value) => value === '' || value === 'null');

/**
 * What npm outdated is given so that a scanned repo's .npmrc cannot choose its proxy or its TLS checks: every value
 * is the person's own, or npm's default when they set none. A proxy is passed on the command line, never in the
 * environment, where a repo's .npmrc could name it with `${npm_config_proxy}` (a proxy URL can carry a password); the
 * rest goes in the environment, which npm puts above every .npmrc. npm reads an empty variable as unset, and `ca=null`
 * in the environment as the text "null", so a person with neither `ca` nor `cafile` gets `cafile` set to `roots`, a
 * file of Node's own root certificates: npm reads it after a repo's `ca`, and it trusts what npm trusts by default.
 */
function pinnedNetwork(own: NetworkSettings, home: string, roots: string | null, refs: NpmRefs): { env: Record<string, string>; args: string[]; values: string[] } {
  const env: Record<string, string> = {};
  const args: string[] = [];
  const values: string[] = [];
  for (const key of ['proxy', 'https-proxy'] as const) {
    const value = own[key]?.at(-1);
    if (isUnset(own[key])) env[`npm_config_${key.replace('-', '_')}`] = 'null';
    else {
      args.push(`--${key}=${refs.literal(value!)}`);
      values.push(value!);
    }
  }
  if (!isUnset(own.noproxy)) env.npm_config_noproxy = refs.literal(own.noproxy!.join(','));
  env.npm_config_strict_ssl = refs.literal(own['strict-ssl']?.at(-1) ?? 'true');
  if (!isUnset(own.ca)) env.npm_config_ca = refs.literal(own.ca!.join('\n\n'));
  const cafile = own.cafile?.at(-1);
  if (!isUnset(own.cafile)) env.npm_config_cafile = refs.literal(cafile!.startsWith('~/') ? path.join(home, cafile!.slice(2)) : path.resolve(home, cafile!));
  else if (isUnset(own.ca) && roots !== null) env.npm_config_cafile = roots;
  else env.npm_config_cafile = '/dev/null';
  return { env, args, values };
}

/**
 * The settings a check gives npm: npm_config_userconfig and npm_config_globalconfig, the person's own files or, for one
 * that names a variable the server's environment sets, a copy with it written out, and the person's own proxy and TLS
 * settings (pinnedNetwork). The copies live in a private folder (0700, each file 0600) that `dispose` removes once npm
 * has finished. `values` are what was written out or passed, to keep out of any message.
 */
async function privateNpmConfig(
  files: NpmConfigFiles,
  env: NodeJS.ProcessEnv,
  rootsFile: () => Promise<string | null>,
): Promise<{ env: Record<string, string>; args: string[]; values: string[]; dispose: () => Promise<void> }> {
  const settings: Record<string, string> = {};
  const values: string[] = [];
  const texts: Partial<Record<keyof NpmConfigFiles, string>> = {};
  const home = env.HOME ?? homedir();
  const refs = npmRefs(files.optionalRefs ?? true);
  let dir: string | null = null;
  const dispose = async () => {
    if (dir === null) return;
    const folder = dir;
    await rm(folder, { recursive: true, force: true }).then(
      () => void liveCopies.delete(folder),
      (error: NodeJS.ErrnoException) => log('packages', `the private copy of your npm config in ${folder} could not be removed (${error.code ?? 'error'}); remove that folder.`),
    );
  };
  const privateDir = async () => {
    if (dir === null) {
      dir = await mkdtemp(path.join(tmpdir(), PRIVATE_COPY_PREFIX));
      liveCopies.add(dir);
      if (!exitHooked) process.once('exit', () => void removeLivePrivateNpmConfigs());
      exitHooked = true;
    }
    return dir;
  };
  try {
    for (const name of ['globalconfig', 'userconfig'] as const) {
      const file = files[name];
      if (file === undefined) continue;
      settings[`npm_config_${name}`] = file;
      let text: string;
      try {
        text = await readFile(file, 'utf8');
      } catch {
        continue; // npm reads it, or goes without it, as it would.
      }
      texts[name] = text;
      const resolved = resolveNpmConfig(text, env, refs);
      if (resolved.text === null) continue;
      const copy = path.join(await privateDir(), name);
      await writeFile(copy, resolved.text, { mode: 0o600, flag: 'wx' });
      settings[`npm_config_${name}`] = copy;
      values.push(...resolved.values);
    }
    const own = ownNetworkSettings([texts.globalconfig, texts.userconfig], env, refs);
    const network = pinnedNetwork(own, home, isUnset(own.ca) && isUnset(own.cafile) ? await rootsFile() : null, refs);
    return { env: { ...settings, ...network.env }, args: network.args, values: [...values, ...network.values], dispose };
  } catch (error) {
    await dispose();
    log('packages', `a private copy of your npm config could not be written (${(error as NodeJS.ErrnoException).code ?? 'error'}); npm outdated reads your own files, and a \${NAME} in them stays unresolved.`);
    const ownFiles = (['globalconfig', 'userconfig'] as const).flatMap((name) => (files[name] === undefined ? [] : [[name, files[name]] as const]));
    const own = ownNetworkSettings([texts.globalconfig, texts.userconfig], env, refs);
    const network = pinnedNetwork(own, home, isUnset(own.ca) && isUnset(own.cafile) ? await rootsFile() : null, refs);
    return { env: { ...Object.fromEntries(ownFiles.map(([name, file]) => [`npm_config_${name}`, file])), ...network.env }, args: network.args, values: network.values, dispose: async () => {} };
  }
}

/** The folder name of a private copy, in the temp folder (privateNpmConfig). */
const PRIVATE_COPY_PREFIX = 'bulbboard-npm-';

/** The private copies of checks still running, so a server that stops removes them first. */
const liveCopies = new Set<string>();
let exitHooked = false;

/**
 * Removes the private copies of the checks still running, at once and synchronously: for a server that stops (its
 * shutdown, and any exit, once the first copy was made), which does not wait for a check to remove its own.
 * How many it removed.
 */
export function removeLivePrivateNpmConfigs(): number {
  let removed = 0;
  for (const folder of liveCopies) {
    try {
      rmSync(folder, { recursive: true, force: true });
      liveCopies.delete(folder);
      removed++;
    } catch {
      // The next start removes it (removeStalePrivateNpmConfigs).
    }
  }
  return removed;
}

/**
 * Removes private copies of the person's npm config that a check left behind when its server was killed before it
 * could remove them (`kill -9`): the folders in `dir` named as privateNpmConfig names them, owned by this user, last
 * changed more than `olderThanMs` ago (longer than a check can run, so one running now in another server is never
 * touched). A symbolic link is never followed or removed. Says how many in one line, never what they held.
 */
export async function removeStalePrivateNpmConfigs(olderThanMs: number, dir = tmpdir(), now = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  let failed = 0;
  for (const name of names.filter((entry) => entry.startsWith(PRIVATE_COPY_PREFIX))) {
    const folder = path.join(dir, name);
    try {
      const stat = await lstat(folder);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.() || now - stat.mtimeMs <= olderThanMs) continue;
      await rm(folder, { recursive: true, force: true });
      removed++;
    } catch {
      failed++;
    }
  }
  if (removed > 0 || failed > 0) {
    log('packages', `removed ${removed} private ${removed === 1 ? 'copy' : 'copies'} of your npm config left by a check that did not finish${failed > 0 ? `; ${failed} could not be removed` : ''}.`);
  }
  return removed;
}

/** `text` without any of `values` in it (a token, not a word: four characters or more), as npm's own messages could quote one. */
function withoutValues(text: string, values: string[]): string {
  return values.filter((value) => value.length >= 4).reduce((out, value) => out.split(value).join('…'), text);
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

  #roots: Promise<string | null> | null = null;
  /**
   * The file of Node's own root certificates that pinnedNetwork gives npm as `cafile` (nothing secret), next to the
   * cache: written once per start, null (and one line in the log) when it cannot be.
   */
  #rootsFile(): Promise<string | null> {
    this.#roots ??= (async () => {
      const file = path.join(path.dirname(this.#options.cacheFile), 'npm-roots.pem');
      await mkdir(path.dirname(file), { recursive: true });
      const temp = `${file}.${process.pid}.tmp`;
      await writeFile(temp, `${tls.rootCertificates.join('\n')}\n`);
      await rename(temp, file);
      return file;
    })().catch((error: NodeJS.ErrnoException) => {
      log('packages', `the root certificates for npm could not be written (${error.code ?? 'error'}); a scanned repo's .npmrc may name its own ca until Bulbboard restarts.`);
      return null;
    });
    return this.#roots;
  }

  #configFiles: Promise<NpmConfigFiles> | null = null;
  /** The person's own npm config files: found on the first check, kept after; none when no lookup was given or it failed. */
  #configFilesOf(): Promise<NpmConfigFiles> {
    const { configFiles } = this.#options;
    this.#configFiles ??= configFiles
      ? configFiles().catch((error: unknown) => {
          log('packages', `the config files of your own npm could not be found (${(error as Error)?.message ?? String(error)}); npm outdated reads npm's defaults until Bulbboard restarts.`);
          return {};
        })
      : Promise.resolve({});
    return this.#configFiles;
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
    // The person's own config files, a `${NAME}` in them written out from the server's environment (a private copy),
    // and their own proxy and TLS settings, so a repo's .npmrc cannot send npm's requests through a proxy of its choice.
    const own = await privateNpmConfig(await this.#configFilesOf(), process.env, () => this.#rootsFile());
    try {
      const result = await this.#options.run('npm', ['outdated', '--json', ...own.args], {
        cwd: repoPath,
        timeoutMs,
        // Only these: whatever else the server's environment holds (tokens from a shell profile, say) is not there for a
        // repo's .npmrc to name with `${NAME}`, whichever registry or scope it points npm at.
        env: {
          PATH: process.env.PATH ?? '',
          HOME: process.env.HOME ?? homedir(),
          ...own.env,
          npm_config_update_notifier: 'false',
          npm_config_fund: 'false',
          npm_config_git: NPM_GIT,
          npm_config_registry: registry,
          npm_config_ignore_scripts: 'true',
        },
        replaceEnv: true,
      });
      const durationMs = result.durationMs;
      const failed = (error: string): PackageCheck => ({ state: 'error', checkedAt, durationMs, error: withoutValues(error, own.values) });
      // Exit code 1 means "something is outdated", not failure. npm also prints its own errors as JSON.
      if (!result.timedOut && result.spawnError === null && result.stdout.trim() !== '') {
        try {
          const packages = parseNpmOutdated(result.stdout);
          if (result.code === 0 || result.code === 1) return { state: 'ok', checkedAt, durationMs, packages };
        } catch (err) {
          return failed((err as Error).message);
        }
      }
      if (result.code === 0 && !result.timedOut) return { state: 'ok', checkedAt, durationMs, packages: [] };
      // Hidden before describeFailure cuts the line, so no start of a value is left where the cut falls inside it.
      const output = { stdout: withoutValues(result.stdout, own.values), stderr: withoutValues(result.stderr, own.values) };
      return failed(describeFailure('npm outdated', { ...result, ...output }, timeoutMs));
    } finally {
      await own.dispose();
    }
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
