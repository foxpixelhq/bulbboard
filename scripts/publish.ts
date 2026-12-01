// node scripts/publish.ts <step>: the release job of .github/workflows/package.yml, on a pushed v* tag only. It
// publishes the tarball the package job built (the bulbboard-release artifact), in this order, each step its own
// step of the job:
//
//   check           the tag is vX.Y.Z, npm is at least 11.5.1 (trusted publishing), the tarball matches its
//                   .sha256 and its package.json is bulbboard X.Y.Z for macOS, the tag's commit is the commit this
//                   run checked out, and that commit is on origin's main
//   wait-ci         CI's full run (ci.yml: a tag, the nightly run or one by hand) of that commit passed; while one
//                   runs, it waits for it
//   github-release  the GitHub Release vX.Y.Z with the tarball, its .sha256 and the version's CHANGELOG.md section
//   npm             npm publish of the same tarball, last: its `latest` tells every install there is an update
//
// A re-run publishes nothing twice: a Release that is there with the same tarball (sha256), and a version on npm
// with the same dist.integrity, count as done; with another tarball they fail the job, for a person to look at.
//
// Only Node's own modules: the release job installs no dependencies (no npm ci, no cache), so nothing of
// node_modules runs next to the publish token. Every step is a function that takes its commands as `exec`, so
// test/package-release.test.ts runs them without gh, npm or a network.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const PACKAGE = 'bulbboard';
/** The first npm with trusted publishing (docs.npmjs.com/trusted-publishers). */
export const MIN_NPM = '11.5.1';
/** The events of ci.yml that start its full run; a pull request's run is the lighter gate. */
export const FULL_RUN_EVENTS = ['push', 'schedule', 'workflow_dispatch'];

export interface Ran {
  code: number | null;
  stdout: string;
  stderr: string;
}
export type Exec = (command: string, args: string[], options?: { cwd?: string; timeoutMs?: number }) => Promise<Ran>;

const exec: Exec = (command, args, options = {}) =>
  new Promise((resolve) => {
    execFile(command, args, { cwd: options.cwd, timeout: options.timeoutMs ?? 120_000, maxBuffer: 20 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as { code: number }).code : null) : 0;
      resolve({ code, stdout, stderr: error && code === null ? `${stderr}${error.message}` : stderr });
    });
  });

const said = (ran: Ran): string => (ran.stderr || ran.stdout).trim().split('\n').slice(-4).join(' | ');

/** X.Y.Z of a release tag's ref (refs/tags/vX.Y.Z), or null for any other ref. */
export function releaseVersion(ref: string): string | null {
  return /^refs\/tags\/v(\d+\.\d+\.\d+)$/.exec(ref)?.[1] ?? null;
}

/** Whether version a (X.Y.Z, anything after it ignored) is at least b. */
export function atLeast(a: string, b: string): boolean {
  const parts = (v: string) => (/^(\d+)\.(\d+)\.(\d+)/.exec(v.trim()) ?? []).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  if (x.length !== 3) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! > y[i]!;
  return true;
}

/** A version's section of a changelog as written: its heading up to the next `## `, without trailing blank lines. */
export function changelogSection(text: string, version: string): string | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start < 0) return null;
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '));
  return lines
    .slice(start, end < 0 ? undefined : end)
    .join('\n')
    .trimEnd();
}

/** npm's dist.integrity of a tarball: sha512, base64. */
export const integrityOf = (bytes: Buffer): string => `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
const sha256Of = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export interface Artifact {
  tarball: string;
  sha256File: string;
  sha256: string;
  integrity: string;
}

/** The tarball of `version` in `dir` against its .sha256 file, and the package.json inside it. Throws what is wrong. */
export async function checkArtifact(dir: string, version: string, run: Exec = exec): Promise<Artifact> {
  const name = `${PACKAGE}-${version}.tgz`;
  const tarball = path.join(dir, name);
  const sha256File = `${tarball}.sha256`;
  if (!existsSync(tarball)) throw new Error(`${name} is not in the artifact (${dir}); the package job packs it`);
  if (!existsSync(sha256File)) throw new Error(`${name}.sha256 is not in the artifact (${dir})`);
  const bytes = readFileSync(tarball);
  const sha256 = sha256Of(bytes);
  const line = readFileSync(sha256File, 'utf8');
  const listed = new RegExp(`^([0-9a-f]{64})  ${name.replace(/\./g, '\\.')}\\n?$`).exec(line)?.[1];
  if (!listed) throw new Error(`${name}.sha256 is not "<sha256>  ${name}": ${JSON.stringify(line.slice(0, 120))}`);
  if (listed !== sha256) throw new Error(`${name} has the sha256 ${sha256}, and its .sha256 file says ${listed}: not the tarball the package job checked`);
  const manifest = await run('tar', ['-xzOf', tarball, 'package/package.json']);
  if (manifest.code !== 0) throw new Error(`tar could not read package/package.json from ${name}: ${said(manifest)}`);
  let pkg: { name?: unknown; version?: unknown; os?: unknown };
  try {
    pkg = JSON.parse(manifest.stdout) as typeof pkg;
  } catch {
    throw new Error(`package/package.json in ${name} is not JSON`);
  }
  if (pkg.name !== PACKAGE || pkg.version !== version) throw new Error(`${name} holds ${String(pkg.name)}@${String(pkg.version)}, not ${PACKAGE}@${version}`);
  if (JSON.stringify(pkg.os) !== '["darwin"]') throw new Error(`${name} lacks "os": ["darwin"] (npm run package adds it)`);
  return { tarball, sha256File, sha256, integrity: integrityOf(bytes) };
}

/** The installed npm is one that can publish with trusted publishing. Throws when it is not. */
export async function checkNpm(run: Exec = exec): Promise<string> {
  const ran = await run('npm', ['--version']);
  const version = ran.stdout.trim();
  if (ran.code !== 0 || !atLeast(version, MIN_NPM)) throw new Error(`npm ${version || '(did not run)'} cannot publish with trusted publishing; it needs ${MIN_NPM} or newer`);
  return version;
}

/** The tag's commit is the commit checked out (`sha`) and is in origin's main. Throws when it is not. */
export async function checkOnMain(tag: string, sha: string, cwd: string, run: Exec = exec): Promise<void> {
  const tagged = await run('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd });
  if (tagged.code !== 0) throw new Error(`there is no tag ${tag} in the checkout`);
  if (tagged.stdout.trim() !== sha) throw new Error(`${tag} is at ${tagged.stdout.trim()}, and this run is for ${sha}: the tag moved after it was pushed`);
  const main = await run('git', ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], { cwd });
  if (main.code !== 0) throw new Error("origin's main is not in the checkout (fetch-depth: 0 fetches it)");
  const ancestor = await run('git', ['merge-base', '--is-ancestor', sha, 'refs/remotes/origin/main'], { cwd });
  if (ancestor.code === 1) throw new Error(`${tag} (${sha}) is not on origin's main: a release is a merged commit of main, never a branch`);
  if (ancestor.code !== 0) throw new Error(`git merge-base did not answer: ${said(ancestor)}`);
}

export interface CiRun {
  event: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
}
export type CiState = { state: 'green' | 'pending' | 'red' | 'none'; detail: string };

/** What CI's runs of one commit say about its full run: passed (green), running (pending), failed (red) or none yet. */
export function ciVerdict(runs: CiRun[]): CiState {
  const full = runs.filter((r) => FULL_RUN_EVENTS.includes(r.event));
  const passed = full.find((r) => r.status === 'completed' && r.conclusion === 'success');
  if (passed) return { state: 'green', detail: `CI's full run passed (${passed.event}): ${passed.html_url ?? ''}`.trim() };
  const running = full.filter((r) => r.status !== 'completed');
  if (running.length) return { state: 'pending', detail: `CI's full run is ${running.map((r) => `${r.status} (${r.event})`).join(', ')}` };
  if (!full.length) return { state: 'none', detail: "CI has no full run of this commit yet (a pull request's run is not one)" };
  return { state: 'red', detail: `CI's full run did not pass: ${full.map((r) => `${r.event} ${r.conclusion} ${r.html_url ?? ''}`.trim()).join('; ')}` };
}

export interface WaitOptions {
  repo: string;
  sha: string;
  run?: Exec;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (line: string) => void;
  /** How long to wait for a running full run. */
  timeoutMs?: number;
  /** How long a commit may have no full run at all (the tag's own run starts with the push). */
  noneMs?: number;
  pollMs?: number;
}

/** Waits until CI's full run of `sha` passed. Throws when it failed, never came, or did not end in time. */
export async function waitForGreenCi(o: WaitOptions): Promise<string> {
  const run = o.run ?? exec;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = o.now ?? Date.now;
  const log = o.log ?? (() => {});
  const start = now();
  const timeoutMs = o.timeoutMs ?? 100 * 60_000;
  const noneMs = o.noneMs ?? 15 * 60_000;
  for (;;) {
    const ran = await run('gh', ['api', `repos/${o.repo}/actions/workflows/ci.yml/runs?head_sha=${o.sha}&per_page=100`]);
    let verdict: CiState;
    if (ran.code !== 0) verdict = { state: 'pending', detail: `gh api did not answer (${said(ran)}); asking again` };
    else {
      try {
        verdict = ciVerdict((JSON.parse(ran.stdout) as { workflow_runs: CiRun[] }).workflow_runs);
      } catch {
        throw new Error(`gh api said something this script cannot read: ${ran.stdout.slice(0, 200)}`);
      }
    }
    log(verdict.detail);
    if (verdict.state === 'green') return verdict.detail;
    if (verdict.state === 'red') throw new Error(`${verdict.detail}. Nothing was published.`);
    const waited = now() - start;
    if (verdict.state === 'none' && waited >= noneMs) throw new Error(`${verdict.detail} after ${Math.round(waited / 60_000)} minutes. Nothing was published.`);
    if (waited >= timeoutMs) throw new Error(`${verdict.detail} after ${Math.round(waited / 60_000)} minutes, the longest this job waits. Nothing was published.`);
    await sleep(o.pollMs ?? 60_000);
  }
}

export interface GithubReleaseOptions {
  repo: string;
  version: string;
  artifact: Artifact;
  /** The text of CHANGELOG.md at the tag. */
  changelog: string;
  run?: Exec;
  log?: (line: string) => void;
}

/**
 * The GitHub Release vX.Y.Z with the tarball, its .sha256 and the CHANGELOG.md section as notes. One that is there
 * already (a re-run) is checked instead: its tarball must have the same sha256. 'created' or 'there'; throws otherwise.
 */
export async function githubRelease(o: GithubReleaseOptions): Promise<'created' | 'there'> {
  const run = o.run ?? exec;
  const log = o.log ?? (() => {});
  const tag = `v${o.version}`;
  const name = path.basename(o.artifact.tarball);
  const notes = changelogSection(o.changelog, o.version);
  if (!notes) throw new Error(`CHANGELOG.md at ${tag} has no ## [${o.version}] section for the release notes`);
  const work = mkdtempSync(path.join(tmpdir(), 'bulbboard-release-'));
  try {
    const view = await run('gh', ['release', 'view', tag, '--repo', o.repo, '--json', 'tagName,assets']);
    if (view.code === 0) {
      const assets = (JSON.parse(view.stdout) as { assets?: { name: string }[] }).assets ?? [];
      if (!assets.some((a) => a.name === name)) throw new Error(`The GitHub Release ${tag} is there without ${name}; a person decides what it should hold`);
      const got = await run('gh', ['release', 'download', tag, '--repo', o.repo, '--pattern', name, '--dir', work], { timeoutMs: 300_000 });
      if (got.code !== 0) throw new Error(`gh release download ${tag} failed: ${said(got)}`);
      const there = sha256Of(readFileSync(path.join(work, name)));
      if (there !== o.artifact.sha256) throw new Error(`The GitHub Release ${tag} has another ${name} (sha256 ${there}, this run's is ${o.artifact.sha256}). Nothing was changed or published.`);
      log(`The GitHub Release ${tag} is there with this tarball (sha256 ${there}): not made again`);
      return 'there';
    }
    if (!/release not found/i.test(view.stderr)) throw new Error(`gh release view ${tag} failed: ${said(view)}`);
    const notesFile = path.join(work, 'notes.md');
    writeFileSync(notesFile, `${notes}\n`);
    // --verify-tag: the Release is made for the tag that was pushed, never a new tag made here.
    const made = await run('gh', ['release', 'create', tag, o.artifact.tarball, o.artifact.sha256File, '--repo', o.repo, '--verify-tag', '--title', `Bulbboard ${o.version}`, '--notes-file', notesFile], { timeoutMs: 300_000 });
    if (made.code !== 0) throw new Error(`gh release create ${tag} failed: ${said(made)}`);
    log(`Made the GitHub Release ${tag} with ${name} and ${name}.sha256`);
    return 'created';
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The dist.integrity npm has for PACKAGE@version, or null when npm has no such version. Throws when npm cannot say. */
export async function registryIntegrity(version: string, run: Exec = exec): Promise<string | null> {
  const ran = await run('npm', ['view', `${PACKAGE}@${version}`, 'dist.integrity', '--json', '--prefer-online']);
  if (ran.code === 0) {
    const text = ran.stdout.trim();
    if (!text) return null;
    try {
      const value = JSON.parse(text) as unknown;
      if (typeof value === 'string' && value) return value;
    } catch {
      // Said below.
    }
    throw new Error(`npm view ${PACKAGE}@${version} dist.integrity said something this script cannot read: ${text.slice(0, 200)}`);
  }
  try {
    if ((JSON.parse(ran.stdout) as { error?: { code?: string } }).error?.code === 'E404') return null;
  } catch {
    // Not npm's JSON error: said below.
  }
  throw new Error(`npm view ${PACKAGE}@${version} failed, so it is not known whether it is published: ${said(ran)}`);
}

/** What to do about npm, from the tarball's integrity and the registry's: publish it, nothing (done), or stop (another tarball). */
export function npmDecision(local: string, registry: string | null): 'publish' | 'done' | 'mismatch' {
  if (registry === null) return 'publish';
  return registry === local ? 'done' : 'mismatch';
}

export interface NpmOptions {
  version: string;
  artifact: Artifact;
  run?: Exec;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  /** How often to ask the registry for the published version before giving up. */
  tries?: number;
}

/**
 * npm publish of the tarball with trusted publishing (no token: the job's OIDC identity), then the registry's
 * dist.integrity must be the tarball's. A version npm has already is not published again: the same integrity is
 * 'done', another one throws. 'published' or 'done'.
 */
export async function publishToNpm(o: NpmOptions): Promise<'published' | 'done'> {
  const run = o.run ?? exec;
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const log = o.log ?? (() => {});
  const spec = `${PACKAGE}@${o.version}`;
  const before = npmDecision(o.artifact.integrity, await registryIntegrity(o.version, run));
  if (before === 'done') {
    log(`${spec} is on npm with this tarball's integrity: not published again`);
    return 'done';
  }
  if (before === 'mismatch') throw new Error(`${spec} is on npm with another integrity than this tarball (${o.artifact.integrity}). A published version is never replaced: a fix is a new version.`);
  const published = await run('npm', ['publish', o.artifact.tarball, '--provenance', '--access', 'public', '--ignore-scripts'], { timeoutMs: 600_000 });
  if (published.code !== 0) throw new Error(`npm publish failed: ${said(published)}`);
  // The registry can take a moment to show a new version.
  const tries = o.tries ?? 10;
  for (let i = 1; i <= tries; i++) {
    const after = npmDecision(o.artifact.integrity, await registryIntegrity(o.version, run));
    if (after === 'done') {
      log(`Published ${spec}; npm's dist.integrity is this tarball's (${o.artifact.integrity})`);
      return 'published';
    }
    if (after === 'mismatch') throw new Error(`npm publish of ${spec} went through, and npm's dist.integrity is not this tarball's (${o.artifact.integrity})`);
    if (i < tries) await sleep(15_000);
  }
  throw new Error(`npm publish of ${spec} went through, and npm still did not show the version after ${tries} tries`);
}

// Run as a step of the release job. The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, '..');
  const step = process.argv[2] ?? '';
  const ref = process.env.GITHUB_REF ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  const sha = process.env.GITHUB_SHA ?? '';
  const version = releaseVersion(ref);
  const log = (line: string) => console.log(line);
  try {
    if (!version) throw new Error(`${ref || 'GITHUB_REF (unset)'} is not a release tag vX.Y.Z; the release job runs on a pushed v* tag only`);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('GITHUB_REPOSITORY and GITHUB_SHA are not set as GitHub Actions sets them');
    const dir = path.join(root, 'dist', 'release');
    if (step === 'check') {
      log(`npm ${await checkNpm()}`);
      const artifact = await checkArtifact(dir, version);
      log(`${path.basename(artifact.tarball)}: sha256 ${artifact.sha256}, integrity ${artifact.integrity}`);
      await checkOnMain(`v${version}`, sha, root);
      log(`v${version} (${sha}) is on origin's main`);
    } else if (step === 'wait-ci') {
      await waitForGreenCi({ repo, sha, log });
    } else if (step === 'github-release') {
      await githubRelease({ repo, version, artifact: await checkArtifact(dir, version), changelog: readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), log });
    } else if (step === 'npm') {
      await checkNpm();
      await publishToNpm({ version, artifact: await checkArtifact(dir, version), log });
    } else {
      throw new Error(`Unknown step "${step}". node scripts/publish.ts check|wait-ci|github-release|npm`);
    }
  } catch (error) {
    console.error(`::error::${(error as Error).message}`);
    process.exitCode = 1;
  }
}
