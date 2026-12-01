// npm run package [-- --dev] [--no-smoke]: packs the release commit into dist/release/bulbboard-X.Y.Z.tgz and checks it
// (--no-smoke stops after step 5; `npm run package -- --smoke-only` is step 6 alone, on what was packed)
// before anyone ships it (steps 1-7):
//
//   1. the tree is clean and HEAD is the tag vX.Y.Z (--dev skips this, and says so)
//   2. npm pack (prepack builds lib/) into dist/release/, then the tarball's package.json gets "os": ["darwin"]
//      (the repo's has none: npm would refuse `npm ci` of a clone on Linux)
//   3. content check: only the allowlist, no .ts in lib/, no test/, docs/, .DS_Store or /Users/ path,
//      the same version inside, the size limits of 2.5
//   4. every runtime dependency in package-lock.json was published at least 2 days ago (brew's
//      --min-release-age=1 would refuse a younger one)
//   5. the checksums, before anything of the registry runs: the .sha256 and the .integrity (npm pack's own, which
//      must be the tarball's), and dist/release/bulbboard.rb rendered from scripts/formula.rb.tmpl
//   6. smoke: a copy of the tarball, in a temp folder, installed into a temp prefix, then --version, selftest, url,
//      and serve on a free port with a temp BULBBOARD_HOME and GET / = 200, then stopped. The install runs the
//      install scripts of dependencies from the registry, so afterwards the tarball and its checksums must still be
//      as step 5 wrote them: the release job publishes exactly what npm pack made
//   7. the publish steps, printed in order. This script runs none of them: the release job of package.yml
//      (scripts/publish.ts) publishes a pushed v* tag's tarball, and a person updates the tap.
//
// Every check is a function that takes its inputs, so test/package-release.test.ts needs no pack and no
// network. The real run (pack, install, serve) is test/package-smoke.check.ts, npm run test:package.
import { type ChildProcess, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { type Runner, run } from '../src/run.ts';
import { checkArtifact, integrityOf } from './publish.ts';

const execFileAsync = promisify(execFile);

/** Where releases are published: the GitHub Release the formula downloads from. */
export const RELEASE_REPO = 'foxpixelhq/bulbboard';
export const TAP = 'foxpixelhq/homebrew-tap';

/** Size limits of the package. `files` counts what is in the tarball. */
export const LIMITS = { tarballBytes: 1.5 * 1024 * 1024, unpackedBytes: 4 * 1024 * 1024, files: 300 };
export type Limits = typeof LIMITS;

/** Days a runtime dependency must be old. */
export const MIN_DEPENDENCY_AGE_DAYS = 2;

export interface PackedFile {
  path: string;
  size: number;
}

/** What `npm pack --json` reports about one tarball. */
export interface PackInfo {
  filename: string;
  /** Bytes of the tarball. */
  size: number;
  unpackedSize: number;
  entryCount: number;
  files: PackedFile[];
  integrity?: string;
  shasum?: string;
}

/**
 * What a package may hold. This is not package.json's `files`: that is what npm packs, this is what the
 * release accepts, so an entry added to `files` by mistake (test/, docs/) is caught here and not shipped.
 */
const ALLOWED: RegExp[] = [
  /^package\.json$/,
  /^LICENSE$/,
  /^README\.md$/,
  /^CHANGELOG\.md$/,
  /^THIRD_PARTY_NOTICES\.md$/,
  /^bin\/(bulbboard|statusline)\.mjs$/,
  /^lib\/.+\.js$/,
  /^public\/.+/,
  /^reviewers\/.+/,
  /^skills\/.+/,
  /^mac\/(Bulbboard\.swift|icon\.svg|build-app\.sh)$/,
];

/** What the runtime reads from the package folder: without these a copy does not work (src/selftest.ts, main.ts, install.ts; lib/brand.js: mac/build-app.sh). */
const REQUIRED = ['package.json', 'README.md', 'CHANGELOG.md', 'bin/bulbboard.mjs', 'bin/statusline.mjs', 'lib/main.js', 'lib/brand.js', 'public/index.html', 'reviewers/PROTOCOL.md', 'skills/bulbboard-park-finding/SKILL.md'];

/** The licences: Bulbboard's own, and those of what it ships (node_modules, the font, the ported code). */
const LICENCES = ['LICENSE', 'THIRD_PARTY_NOTICES.md'];

/** Why a path may not be in the package, or null when it is allowed. */
function whyRefused(file: string): string | null {
  if (path.posix.basename(file) === '.DS_Store') return '.DS_Store is never shipped';
  if (/^test\//.test(file)) return 'test/ is never shipped';
  if (/^docs\//.test(file)) return 'docs/ is never shipped (the README links to GitHub)';
  if (/^src\//.test(file)) return 'src/ is never shipped (lib/ is built from it)';
  if (/^lib\/.*\.ts$/.test(file)) return 'a .ts file in lib/ (a package ships the built .js; declarations are not shipped)';
  if (/\.map$/.test(file)) return 'a source map is never shipped';
  if (!ALLOWED.some((re) => re.test(file))) return 'not on the allowlist';
  return null;
}

const size = (bytes: number): string => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`);

/** Step 3, from what npm pack reports: the problems, none when the package is as it should be. */
export function checkContents(info: PackInfo, limits: Limits = LIMITS): string[] {
  const problems: string[] = [];
  for (const file of info.files) {
    const why = whyRefused(file.path);
    if (why) problems.push(`${file.path}: ${why}`);
  }
  const have = new Set(info.files.map((f) => f.path));
  for (const need of REQUIRED) if (!have.has(need)) problems.push(`${need} is missing, and the runtime reads it`);
  for (const need of LICENCES) if (!have.has(need)) problems.push(`${need} is missing, and the licences ship with the package`);
  if (info.size > limits.tarballBytes) problems.push(`The tarball is ${size(info.size)}, over the limit of ${size(limits.tarballBytes)}`);
  if (info.unpackedSize > limits.unpackedBytes) problems.push(`The unpacked package is ${size(info.unpackedSize)}, over the limit of ${size(limits.unpackedBytes)}`);
  if (info.files.length > limits.files) problems.push(`The package has ${info.files.length} files, over the limit of ${limits.files}`);
  return problems;
}

const TEXT = /\.(m?js|json|md|html|css|svg|sh|swift|txt|tmpl)$|^LICENSE$/;

/** The made-up homes of the examples in comments and in the demo (src/demo.ts): not a path of anyone who built the package. */
const EXAMPLE_HOMES = new Set(['ada', 'me']);

/**
 * A file's text against what must not be in a package: the path of someone's home folder, /Users/<name>.
 * The example homes above and a bare `/Users/` (a prefix test) are not one.
 */
export function scanText(file: string, text: string): string[] {
  const homes = new Set<string>();
  for (const [, name] of text.matchAll(/\/Users\/([A-Za-z0-9._-]+)/g)) if (!EXAMPLE_HOMES.has(name!)) homes.add(name!);
  return [...homes].map((name) => `${file}: has the path /Users/${name} in it`);
}

type ViewTime = (name: string, version: string) => Promise<Date | null>;

/** When `name@version` was published, from `npm view name time --json`; null when the registry could not say. */
export const registryTime =
  (runner: Runner, cwd: string): ViewTime =>
  async (name, version) => {
    const result = await runner('npm', ['view', name, 'time', '--json'], { cwd, timeoutMs: 60_000 });
    if (result.code !== 0) return null;
    try {
      const when = (JSON.parse(result.stdout) as Record<string, string>)[version];
      const date = when ? new Date(when) : null;
      return date && !Number.isNaN(date.getTime()) ? date : null;
    } catch {
      return null;
    }
  };

const age = (ms: number): string => {
  const days = Math.floor(ms / 86_400_000);
  if (days >= 1) return `${days} day${days === 1 ? '' : 's'}`;
  const hours = Math.floor(ms / 3_600_000);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
};

/**
 * Step 4: the runtime dependencies (package-lock.json, without the dev ones) that are younger than
 * `minDays`, or whose date the registry did not give. Brew's min-release-age would refuse them.
 */
export async function youngDependencies(lockText: string, view: ViewTime, now: Date, minDays = MIN_DEPENDENCY_AGE_DAYS): Promise<string[]> {
  const lock = JSON.parse(lockText) as { packages?: Record<string, { version?: string; dev?: boolean; link?: boolean }> };
  const runtime = Object.entries(lock.packages ?? {})
    .filter(([key, entry]) => key.startsWith('node_modules/') && !entry.dev && !entry.link && entry.version)
    .map(([key, entry]) => ({ name: key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length), version: entry.version! }));
  const found = await Promise.all(
    runtime.map(async ({ name, version }) => {
      const published = await view(name, version).catch(() => null);
      if (!published) return `${name}@${version}: could not find out when it was published, so it is not known to be ${minDays} days old`;
      const ms = now.getTime() - published.getTime();
      return ms < minDays * 86_400_000
        ? `${name}@${version} was published ${age(ms)} ago; a dependency must be ${minDays} days old (brew --min-release-age would refuse it). Pin the version before it`
        : null;
    }),
  );
  return found.filter((line): line is string => line !== null);
}

/** Step 1: a clean tree and HEAD at the tag. With `dev` neither is looked at, and the warning says so. */
export async function checkTree(root: string, version: string, { run: runner, dev }: { run: Runner; dev: boolean }): Promise<{ problems: string[]; warnings: string[] }> {
  if (dev) {
    return {
      problems: [],
      warnings: [`*** --dev: the clean tree and the tag v${version} were NOT checked. This tarball is NOT a release: do not ship it, publish it or give it to Homebrew. ***`],
    };
  }
  const git = (...args: string[]) => runner('git', args, { cwd: root, timeoutMs: 30_000 });
  const problems: string[] = [];
  const status = await git('status', '--porcelain');
  if (status.code !== 0) problems.push(`git status did not work: ${status.stderr.trim()}`);
  else if (status.stdout.trim() !== '') problems.push('The tree has uncommitted changes. Commit them (or run with --dev for a local check that is not a release).');
  const head = await git('rev-parse', 'HEAD');
  const tag = await git('rev-parse', '--verify', '--quiet', `refs/tags/v${version}^{commit}`);
  if (tag.code !== 0) problems.push(`There is no tag v${version}. npm run release -- ${version} makes it (or run with --dev for a local check that is not a release).`);
  else if (head.code !== 0 || head.stdout.trim() !== tag.stdout.trim()) problems.push(`HEAD is not at v${version}. Check out the tag, or release again.`);
  return { problems, warnings: [] };
}

/** Step 6: the formula from its template. Every {{NAME}} must have a value, and the values must be what they say. */
export function renderFormula(template: string, values: { version: string; sha256: string; repo?: string }): string {
  if (!/^\d+\.\d+\.\d+$/.test(values.version)) throw new Error(`"${values.version}" is not a version (X.Y.Z)`);
  if (!/^[0-9a-f]{64}$/.test(values.sha256)) throw new Error(`"${values.sha256}" is not a sha256 (64 hex digits)`);
  const given: Record<string, string> = { VERSION: values.version, SHA256: values.sha256, REPO: values.repo ?? RELEASE_REPO };
  return template.replace(/\{\{(\w+)\}\}/g, (_all, name: string) => {
    const value = given[name];
    if (value === undefined) throw new Error(`the formula template has {{${name}}} and no value for it`);
    return value;
  });
}

/** Step 7: how this tarball is published, in order (docs/release.md). Printed; this script runs none of it. */
export function publishSteps(version: string, outDir: string): string[] {
  const tgz = `${outDir}/bulbboard-${version}.tgz`;
  return [
    'Nothing was published by this script. On the pushed tag v' + version + ', the release job of package.yml (scripts/publish.ts) publishes this tarball, in this order:',
    `  1. checks the environment npm and the ruleset "release tags", ${tgz} against its .sha256 and .integrity, that v${version} is on origin's main, and waits until CI's full run of that commit passed`,
    `  2. gh release create v${version} ${tgz} ${tgz}.sha256 --verify-tag --notes-file <this version's section of CHANGELOG.md>`,
    `  3. npm publish ${tgz} --provenance --access public --ignore-scripts   (trusted publishing: no token, no OTP)`,
    `     then npm view bulbboard@${version} dist.integrity    must equal the integrity above (a re-run publishes nothing twice)`,
    `  4. by hand, after it: the tap. Copy ${outDir}/bulbboard.rb to ${TAP}/Formula/bulbboard.rb, then`,
    '       brew audit --strict --online',
    `       brew install --build-from-source ${TAP.replace('homebrew-', '')}/bulbboard && brew test bulbboard`,
    '       and commit and push it (a pull request)',
    '  npm is the last thing CI publishes: its `latest` is the signal "there is an update" for everyone.',
  ];
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as import('node:net').AddressInfo;
      probe.close(() => resolve(port));
    });
  });

interface Exec {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** Runs a command with exactly `env` (nothing of this session's BULBBOARD_* leaks in). */
function exec(command: string, args: string[], env: Record<string, string>, timeoutMs: number, cwd?: string): Promise<Exec> {
  return new Promise((resolve) => {
    execFile(command, args, { env, cwd, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code as number) : null) : 0;
      resolve({ code, stdout, stderr: error && code === null ? `${stderr}${error.message}` : stderr });
    });
  });
}

/** Signals the child's whole process group (it was started detached): what the server started goes with it. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid) process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

/** SIGTERM, then SIGKILL after `graceMs`, to the server and what it started; resolves once the server has ended. */
async function stopChild(child: ChildProcess, graceMs = 10_000): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    signalGroup(child, 'SIGKILL');
    return;
  }
  const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  signalGroup(child, 'SIGTERM');
  const timer = setTimeout(() => signalGroup(child, 'SIGKILL'), graceMs);
  await ended;
  clearTimeout(timer);
  // Whatever it started and did not end with it (a `claude` check writes to HOME on its own time).
  signalGroup(child, 'SIGKILL');
}

/** Starts `bulbboard serve` on a free port; again on another when another process took it first. */
async function startServe(bin: string, env: Record<string, string>, readyMs = 30_000): Promise<{ child: ChildProcess; port: number; output: () => string }> {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const port = await freePort();
    const child = spawn(bin, ['serve'], { env: { ...env, BULBBOARD_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let output = '';
    const outcome = await new Promise<'ready' | 'ended' | 'slow'>((resolve) => {
      const timer = setTimeout(() => resolve('slow'), readyMs);
      child.stdout!.on('data', (chunk: Buffer) => {
        output += chunk.toString();
        if (output.includes('Bulbboard is running.')) {
          clearTimeout(timer);
          resolve('ready');
        }
      });
      child.stderr!.on('data', (chunk: Buffer) => void (output += chunk.toString()));
      child.on('close', () => {
        clearTimeout(timer);
        resolve('ended');
      });
    });
    if (outcome === 'ready') return { child, port, output: () => output };
    await stopChild(child, 1_000);
    if (outcome === 'slow') throw new Error(`serve did not start within ${readyMs} ms:\n${output.trim()}`);
    if (!/Port \d+ is already in use|already running on port/.test(output)) throw new Error(`serve ended with ${child.exitCode} before it was running:\n${output.trim()}`);
  }
  throw new Error('serve lost the race for a free port 5 times');
}

/**
 * Step 5: the tarball installed the way a user installs it (npm install -g --prefix <tmp>), and run: --version,
 * selftest, serve with a temp BULBBOARD_HOME and GET / = 200, url, then serve stopped. Resolves with the
 * problems (none when all of it works) and the lines it checked. The prefix and HOME are temp folders
 * that are removed after; nothing of the real ~/.config/bulbboard is read or written.
 */
export async function smokeInstall(tarball: string, version: string, log: (line: string) => void = () => {}): Promise<{ problems: string[]; passed: string[] }> {
  const problems: string[] = [];
  const passed: string[] = [];
  const work = mkdtempSync(path.join(tmpdir(), 'bulbboard-smoke-'));
  const prefix = path.join(work, 'prefix');
  const home = path.join(work, 'home');
  mkdirSync(home);
  const cleanEnv: Record<string, string> = { PATH: `${path.dirname(process.execPath)}:${process.env.PATH ?? ''}`, HOME: home, BULBBOARD_HOME: path.join(home, '.config', 'bulbboard'), TMPDIR: process.env.TMPDIR ?? tmpdir(), LANG: 'C.UTF-8' };
  let server: ChildProcess | undefined;
  try {
    log(`smoke: npm install -g --prefix ${prefix} ${path.basename(tarball)}`);
    // npm keeps its cache in the real home, so the dependencies are not downloaded again and again.
    const installed = await exec('npm', ['install', '-g', '--prefix', prefix, '--no-fund', '--no-audit', '--no-update-notifier', tarball], { ...(process.env as Record<string, string>), npm_config_loglevel: 'error' }, 5 * 60_000);
    if (installed.code !== 0) {
      problems.push(`npm install of the tarball failed (${installed.code}): ${(installed.stderr || installed.stdout).trim().split('\n').slice(-6).join(' | ')}`);
      return { problems, passed };
    }
    passed.push('npm install -g from the tarball');
    const bin = path.join(prefix, 'bin', 'bulbboard');
    if (!existsSync(bin)) {
      problems.push(`the install made no ${bin}`);
      return { problems, passed };
    }

    const versionRun = await exec(bin, ['--version'], cleanEnv, 60_000);
    if (versionRun.code === 0 && versionRun.stdout.includes(version)) passed.push(`--version: ${versionRun.stdout.trim().split('\n')[0]}`);
    else problems.push(`bulbboard --version did not print ${version} (exit ${versionRun.code}): ${(versionRun.stdout + versionRun.stderr).trim().slice(0, 300)}`);

    const selftest = await exec(bin, ['selftest'], cleanEnv, 60_000);
    if (selftest.code === 0 && selftest.stdout.includes('selftest passed')) passed.push('selftest passed');
    else problems.push(`bulbboard selftest failed (exit ${selftest.code}): ${(selftest.stdout + selftest.stderr).trim().slice(-600)}`);

    log('smoke: bulbboard serve on a free port');
    const started = await startServe(bin, cleanEnv);
    server = started.child;
    const page = await fetch(`http://127.0.0.1:${started.port}/`, { signal: AbortSignal.timeout(15_000) }).catch((error: Error) => error);
    if (page instanceof Error) problems.push(`GET / on port ${started.port} did not answer: ${page.message}`);
    else if (page.status === 200) passed.push(`serve: GET / = 200 on port ${started.port}`);
    else problems.push(`GET / on port ${started.port} answered ${page.status}, not 200`);

    const url = await exec(bin, ['url'], { ...cleanEnv, BULBBOARD_PORT: String(started.port) }, 60_000);
    if (url.code === 0 && url.stdout.trim().startsWith(`http://127.0.0.1:${started.port}/`)) passed.push('url');
    else problems.push(`bulbboard url did not print the link of port ${started.port} (exit ${url.code}): ${(url.stdout + url.stderr).trim().slice(0, 300)}`);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  } finally {
    if (server) await stopChild(server);
    if (server) passed.push('serve stopped');
    // The folder is ours: made above, in a place of its own. What the server started in a process group of
    // its own (a `claude` check) can write to HOME after the server is gone, so it is removed until it
    // stays removed.
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch (error) {
        log(`smoke: could not remove ${work}: ${(error as Error).message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 700));
      if (!existsSync(work)) break;
    }
  }
  return { problems, passed };
}

export interface Checksums {
  sha256: string;
  /** npm's dist.integrity of the tarball (sha512), as npm pack reported it. */
  integrity: string;
}

const sumLines = (tarball: string, sums: Checksums) => ({
  [`${tarball}.sha256`]: `${sums.sha256}  ${path.basename(tarball)}\n`,
  [`${tarball}.integrity`]: `${sums.integrity}  ${path.basename(tarball)}\n`,
});

/**
 * Step 5: writes <tarball>.sha256 and <tarball>.integrity, the checksums the release job holds the tarball to
 * (scripts/publish.ts). `packed` is the integrity npm pack reported; it must be the tarball's own. Throws otherwise.
 */
export function writeChecksums(tarball: string, packed: string | undefined): Checksums {
  const bytes = readFileSync(tarball);
  const integrity = integrityOf(bytes);
  if (!packed) throw new Error('npm pack --json reported no integrity for the tarball');
  if (packed !== integrity) throw new Error(`npm pack reported the integrity ${packed}, and the tarball on disk has ${integrity}`);
  const sums = { sha256: createHash('sha256').update(bytes).digest('hex'), integrity };
  for (const [file, line] of Object.entries(sumLines(tarball, sums))) writeFileSync(file, line);
  return sums;
}

/**
 * Step 6: the smoke install of a copy of the tarball in a temp folder of its own, never of the file that ships. The
 * install runs the install scripts of dependencies from the registry; afterwards the tarball, its .sha256 and its
 * .integrity must still be exactly as step 5 wrote them, and each file of `also` (the formula) exactly its text, or
 * nothing ships. In CI this runs only after the artifact is uploaded (package.yml), so nothing the install leaves
 * running can reach what the release job publishes; the check here is for a run on one computer.
 */
export async function smokeFromCopy(
  tarball: string,
  sums: Checksums,
  smoke: (copy: string) => Promise<{ problems: string[]; passed: string[] }>,
  also: Record<string, string> = {},
): Promise<{ problems: string[]; passed: string[] }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-smoke-copy-'));
  let result: { problems: string[]; passed: string[] };
  try {
    const copy = path.join(dir, path.basename(tarball));
    copyFileSync(tarball, copy);
    result = await smoke(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const problems = [...result.problems];
  const now = existsSync(tarball) ? createHash('sha256').update(readFileSync(tarball)).digest('hex') : '(gone)';
  if (now !== sums.sha256) problems.push(`${path.basename(tarball)} changed during the smoke install (sha256 ${now}, packed ${sums.sha256}): it is not shipped`);
  for (const [file, text] of Object.entries({ ...sumLines(tarball, sums), ...also })) {
    const there = existsSync(file) ? readFileSync(file, 'utf8') : '(gone)';
    if (there !== text) problems.push(`${path.basename(file)} changed during the smoke install: it is not shipped`);
  }
  return { problems, passed: result.passed };
}

/**
 * `npm run package -- --smoke-only`: step 6 on what an earlier `npm run package -- --no-smoke` packed into `outDir`,
 * after CI uploaded it. The tarball must still match its .sha256 and .integrity (and be bulbboard@version for macOS,
 * as the release job checks it) before its copy is installed.
 */
export async function smokePacked(outDir: string, version: string, smoke: (copy: string) => Promise<{ problems: string[]; passed: string[] }>): Promise<{ problems: string[]; passed: string[] }> {
  let artifact: Awaited<ReturnType<typeof checkArtifact>>;
  try {
    artifact = await checkArtifact(outDir, version);
  } catch (error) {
    return { problems: [(error as Error).message], passed: [] };
  }
  const formula = path.join(outDir, 'bulbboard.rb');
  return smokeFromCopy(artifact.tarball, artifact, smoke, existsSync(formula) ? { [formula]: readFileSync(formula, 'utf8') } : {});
}

export interface PackageOptions {
  root: string;
  /** Where the tarball and the formula go. */
  outDir: string;
  dev: boolean;
  run: Runner;
  viewTime: ViewTime;
  now: Date;
  log: (line: string) => void;
  limits?: Limits;
  /** false: no install and no server; for a test of the other steps. Not on a system the package cannot be installed on (smokePlan). */
  smoke?: boolean;
  /** The system the script runs on; process.platform when absent. */
  platform?: NodeJS.Platform;
}

export type PackageResult =
  | { ok: true; tarball: string; sha256: string; integrity: string; formula: string; steps: string[]; warnings: string[]; passed: string[] }
  | { ok: false; problems: string[]; warnings: string[] };

/**
 * Makes the packed tarball's package.json say `"os": ["darwin"]`, so `npm install -g bulbboard` on another system
 * stops with npm's own EBADPLATFORM. The repo's package.json must not have it: npm checks `os` of the root package
 * as well, so `npm ci` of a clone on Linux (CI, contributors) would fail. The tarball is unpacked, edited and packed
 * again by `npm pack` itself (--ignore-scripts: the unpacked folder has no build to run, and its postpack would
 * delete lib/), so the archive stays npm's: owner and file times fixed, the same bytes whoever packs it. What the
 * second pack reports (files, sizes, integrity, shasum) is returned and is what the content and size checks read,
 * so they judge the tarball that ships. A problem text when it cannot be done.
 */
export async function restrictToMac(tarball: string, runner: Runner): Promise<PackInfo | string> {
  const dir = mkdtempSync(path.join(tmpdir(), 'bulbboard-package-os-'));
  try {
    const untar = await runner('tar', ['-xzf', tarball, '-C', dir], { timeoutMs: 120_000 });
    if (untar.code !== 0) return `tar could not unpack the tarball to add "os": ${untar.stderr.trim()}`;
    const file = path.join(dir, 'package', 'package.json');
    let manifest: Record<string, unknown>;
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return 'the tarball has no readable package.json to add "os" to';
    }
    writeFileSync(file, `${JSON.stringify({ ...manifest, os: ['darwin'] }, null, 2)}\n`);
    const out = path.join(dir, 'out');
    mkdirSync(out);
    const packed = await runner('npm', ['pack', path.join(dir, 'package'), '--json', '--ignore-scripts', '--pack-destination', out], { cwd: dir, timeoutMs: 120_000 });
    if (packed.code !== 0) return `npm pack could not pack the tarball again: ${(packed.stderr || packed.stdout).trim().split('\n').slice(-6).join(' | ')}`;
    let info: PackInfo;
    try {
      info = (JSON.parse(packed.stdout) as PackInfo[])[0]!;
      if (!info?.filename || !Array.isArray(info.files)) throw new Error('no filename or files');
    } catch (error) {
      return `npm pack --json said something this script cannot read when it packed the tarball again (${(error as Error).message}): ${packed.stdout.trim().slice(0, 200)}`;
    }
    copyFileSync(path.join(out, info.filename), tarball);
    return { ...info, filename: path.basename(tarball) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Whether step 5 (the tarball installed and run) happens. The package is darwin-only, so it cannot be installed
 * anywhere else: there only the pack and the content checks run, and the skip is said. `smoke: false` is the
 * caller's own choice and needs no word.
 */
export function smokePlan(smoke: boolean | undefined, platform: NodeJS.Platform): { run: boolean; skipped: string | null } {
  if (smoke === false) return { run: false, skipped: null };
  if (platform !== 'darwin') return { run: false, skipped: `smoke install skipped on ${platform}: the package is darwin-only, so it cannot be installed here. The macOS job installs and runs it; this one keeps the pack and the content checks.` };
  return { run: true, skipped: null };
}

/** The package from the folder `dir` where the tarball was unpacked: its version, and the text files with a /Users/ path. */
export function inspectUnpacked(dir: string, files: PackedFile[]): { version: string | null; problems: string[] } {
  const problems: string[] = [];
  let version: string | null = null;
  try {
    const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version?: string; os?: unknown };
    version = manifest.version ?? null;
    if (JSON.stringify(manifest.os) !== '["darwin"]') problems.push('package.json in the tarball lacks "os": ["darwin"] (restrictToMac adds it)');
  } catch {
    // Reported by the caller as a version that is not there.
  }
  for (const file of files) {
    if (!TEXT.test(file.path) && !TEXT.test(path.posix.basename(file.path))) continue;
    problems.push(...scanText(file.path, readFileSync(path.join(dir, file.path), 'utf8')));
  }
  return { version, problems };
}

export async function packageRelease(o: PackageOptions): Promise<PackageResult> {
  const warnings: string[] = [];
  const refuse = (problems: string[]): PackageResult => ({ ok: false, problems, warnings });
  const pkg = JSON.parse(readFileSync(path.join(o.root, 'package.json'), 'utf8')) as { version: string };
  const version = pkg.version;

  // 1
  const tree = await checkTree(o.root, version, { run: o.run, dev: o.dev });
  warnings.push(...tree.warnings);
  for (const w of tree.warnings) o.log(w);
  if (tree.problems.length) return refuse(tree.problems);

  // 2
  mkdirSync(o.outDir, { recursive: true });
  o.log(`npm pack into ${o.outDir} (prepack builds lib/)`);
  const packed = await o.run('npm', ['pack', '--json', '--pack-destination', o.outDir], { cwd: o.root, timeoutMs: 5 * 60_000 });
  if (packed.code !== 0) return refuse([`npm pack failed (${packed.code}): ${(packed.stderr || packed.stdout).trim().split('\n').slice(-8).join(' | ')}`]);
  let info: PackInfo;
  try {
    info = (JSON.parse(packed.stdout) as PackInfo[])[0]!;
    if (!info?.filename) throw new Error('no filename');
  } catch (error) {
    return refuse([`npm pack --json said something this script cannot read (${(error as Error).message}): ${packed.stdout.trim().slice(0, 200)}`]);
  }
  const tarball = path.join(o.outDir, info.filename);
  // The published package, not the repo's, is for macOS only; what is checked from here on is the tarball as it stays.
  const restricted = await restrictToMac(tarball, o.run);
  if (typeof restricted === 'string') {
    rmSync(tarball, { force: true });
    return refuse([restricted]);
  }
  info = restricted;

  // 3 and 4: all the problems at once, so one run shows everything to fix.
  const problems = checkContents(info, o.limits);
  const unpacked = mkdtempSync(path.join(tmpdir(), 'bulbboard-package-'));
  try {
    const untar = await o.run('tar', ['-xzf', tarball, '-C', unpacked], { timeoutMs: 120_000 });
    if (untar.code !== 0) problems.push(`tar could not unpack the tarball: ${untar.stderr.trim()}`);
    else {
      const seen = inspectUnpacked(path.join(unpacked, 'package'), info.files);
      problems.push(...seen.problems);
      if (seen.version !== version) problems.push(`package.json in the tarball has version ${seen.version ?? '(none)'}, not ${version}`);
    }
  } finally {
    rmSync(unpacked, { recursive: true, force: true });
  }
  o.log('checking when the runtime dependencies were published');
  const lockText = readFileSync(path.join(o.root, 'package-lock.json'), 'utf8');
  problems.push(...(await youngDependencies(lockText, o.viewTime, o.now)));
  if (problems.length) {
    rmSync(tarball, { force: true });
    return refuse(problems);
  }

  // 5: before anything of the registry runs (step 6).
  const formula = path.join(o.outDir, 'bulbboard.rb');
  const discard = () => {
    for (const file of [tarball, `${tarball}.sha256`, `${tarball}.integrity`, formula]) rmSync(file, { force: true });
  };
  let sums: Checksums;
  try {
    sums = writeChecksums(tarball, info.integrity);
  } catch (error) {
    discard();
    return refuse([(error as Error).message]);
  }
  const template = readFileSync(path.join(import.meta.dirname, 'formula.rb.tmpl'), 'utf8');
  const formulaText = renderFormula(template, { version, sha256: sums.sha256 });
  writeFileSync(formula, formulaText);

  // 6
  const passed: string[] = [];
  const plan = smokePlan(o.smoke, o.platform ?? process.platform);
  if (plan.skipped) {
    warnings.push(plan.skipped);
    o.log(plan.skipped);
  }
  if (plan.run) {
    const smoke = await smokeFromCopy(tarball, sums, (copy) => smokeInstall(copy, version, o.log), { [formula]: formulaText });
    passed.push(...smoke.passed);
    if (smoke.problems.length) {
      discard();
      return refuse(smoke.problems);
    }
  }

  // 7
  return { ok: true, tarball, sha256: sums.sha256, integrity: sums.integrity, formula, steps: o.dev ? [] : publishSteps(version, path.relative(o.root, o.outDir) || '.'), warnings, passed };
}

// Run as a script (npm run package). The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, '..');
  const outDir = path.join(root, 'dist', 'release');
  const args = process.argv.slice(2);
  const usage = 'npm run package [-- [--dev] [--no-smoke]] | npm run package -- --smoke-only';
  const unknown = args.filter((arg) => !['--dev', '--no-smoke', '--smoke-only'].includes(arg));
  if (unknown.length || (args.includes('--smoke-only') && args.length > 1)) {
    console.error(`${unknown.length ? `Unknown argument ${unknown[0]}` : '--smoke-only goes alone'}. ${usage}`);
    process.exit(2);
  }
  // CI packs with --no-smoke, uploads the artifact, and only then runs --smoke-only: nothing the install of
  // dependencies from the registry starts can reach what the release job publishes (step 6).
  if (args.includes('--smoke-only')) {
    const version = (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version;
    const plan = smokePlan(undefined, process.platform);
    if (plan.skipped) console.log(plan.skipped);
    if (plan.run) {
      const smoke = await smokePacked(outDir, version, (copy) => smokeInstall(copy, version, (line) => console.log(line)));
      for (const line of smoke.passed) console.log(`ok  ${line}`);
      if (smoke.problems.length) {
        console.error(`\nnpm run package -- --smoke-only: refused. ${smoke.problems.length} problem(s):`);
        for (const problem of smoke.problems) console.error(`  - ${problem}`);
        process.exitCode = 1;
      }
    }
    process.exit();
  }
  const dev = args.includes('--dev');
  const noSmoke = args.includes('--no-smoke');
  const result = await packageRelease({ root, outDir, dev, run, viewTime: registryTime(run, root), now: new Date(), log: (line) => console.log(line), ...(noSmoke ? { smoke: false } : {}) });
  if (noSmoke) console.log('smoke install: not in this run (--no-smoke); npm run package -- --smoke-only runs it on the packed tarball');
  if (!result.ok) {
    console.error(`\nnpm run package: refused. ${result.problems.length} problem(s):`);
    for (const problem of result.problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
  } else {
    for (const line of result.passed) console.log(`ok  ${line}`);
    console.log(`\ntarball   ${result.tarball}`);
    console.log(`sha256    ${result.sha256}`);
    if (result.integrity) console.log(`integrity ${result.integrity}`);
    console.log(`formula   ${result.formula}`);
    if (dev) {
      console.log('\n*** --dev: a local check, not a release. No publish steps are printed. ***');
    } else {
      console.log(`\n${result.steps.join('\n')}`);
    }
  }
}
