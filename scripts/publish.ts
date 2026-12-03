// node scripts/publish.ts <step>: the release job of .github/workflows/package.yml, on a pushed v* tag only. It
// publishes the tarball the package job built (the bulbboard-release artifact), in this order, each step its own
// step of the job:
//
//   check           the environment npm lets only v* tags deploy and the ruleset "release tags" holds them, the tag is
//                   vX.Y.Z, npm is at least 11.5.1 (trusted publishing), the tarball matches its .sha256 and the
//                   .integrity npm pack made, and its package.json is bulbboard X.Y.Z for macOS, the tag's commit is
//                   the commit this run checked out, and that commit is on origin's main. `check --dry-run` is the
//                   same on a pull request (the job release-dry-run), without a tag: see runCheck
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

/**
 * The tarball of `version` in `dir` against its .sha256 and its .integrity (npm pack's, both written before the smoke
 * install ran anything of the registry: scripts/package.ts), and the package.json inside it. Throws what is wrong.
 */
export async function checkArtifact(dir: string, version: string, run: Exec = exec): Promise<Artifact> {
  const name = `${PACKAGE}-${version}.tgz`;
  const tarball = path.join(dir, name);
  const sha256File = `${tarball}.sha256`;
  const integrityFile = `${tarball}.integrity`;
  if (!existsSync(tarball)) throw new Error(`${name} is not in the artifact (${dir}); the package job packs it`);
  for (const file of [sha256File, integrityFile]) if (!existsSync(file)) throw new Error(`${path.basename(file)} is not in the artifact (${dir})`);
  const bytes = readFileSync(tarball);
  const sha256 = sha256Of(bytes);
  const integrity = integrityOf(bytes);
  /** What a "<sum>  <name>" file lists, or a throw when it is not one. */
  const listedIn = (file: string, sum: RegExp): string => {
    const line = readFileSync(file, 'utf8');
    const found = new RegExp(`^(${sum.source})  ${name.replace(/\./g, '\\.')}\\n?$`).exec(line)?.[1];
    if (!found) throw new Error(`${path.basename(file)} is not "<sum>  ${name}": ${JSON.stringify(line.slice(0, 120))}`);
    return found;
  };
  const listed = listedIn(sha256File, /[0-9a-f]{64}/);
  if (listed !== sha256) throw new Error(`${name} has the sha256 ${sha256}, and its .sha256 file says ${listed}: not the tarball the package job checked`);
  const packed = listedIn(integrityFile, /sha512-[A-Za-z0-9+/]+={0,2}/);
  if (packed !== integrity) throw new Error(`${name} has the integrity ${integrity}, and npm pack made ${packed}: not the tarball npm pack made`);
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
  return { tarball, sha256File, sha256, integrity };
}

/** The release tags ruleset: only the repository role admin (actor 5) may create, move or delete a v* tag. */
export const RULESET = 'release tags';
const ADMIN_ROLE = { actor_type: 'RepositoryRole', actor_id: 5 };

/**
 * What GitHub enforces around the release (docs/release.md, What GitHub enforces), read before anything is published:
 * the environment `npm` lets only v* tags deploy (exactly that one policy), and the ruleset "release tags" holds every
 * v* tag. A repository whose environment was deleted (a job that names a missing environment makes it without rules)
 * or loosened stops here. The ruleset's bypass list is shown only to whoever can edit the ruleset: it is checked when
 * GitHub gives it. The lines it checked; throws what is wrong.
 */
export async function checkEnvironment(repo: string, run: Exec = exec): Promise<string[]> {
  const get = async (endpoint: string): Promise<unknown> => {
    const ran = await run('gh', ['api', `repos/${repo}/${endpoint}`]);
    if (ran.code !== 0) throw new Error(`gh api repos/${repo}/${endpoint} failed: ${said(ran)}. Nothing was published.`);
    try {
      return JSON.parse(ran.stdout) as unknown;
    } catch {
      throw new Error(`gh api repos/${repo}/${endpoint} said something this script cannot read: ${ran.stdout.slice(0, 200)}`);
    }
  };
  const stop = (what: string) => new Error(`${what}. Nothing was published: docs/release.md has the gh api commands that set it up.`);
  const environment = (await get('environments/npm')) as { deployment_branch_policy?: { protected_branches?: boolean; custom_branch_policies?: boolean } | null };
  const policy = environment.deployment_branch_policy;
  if (policy?.custom_branch_policies !== true || policy.protected_branches !== false) throw stop(`The environment npm does not limit deployments to its own policies (deployment_branch_policy ${JSON.stringify(policy ?? null)})`);
  const policies = ((await get('environments/npm/deployment-branch-policies')) as { branch_policies?: { name: string; type?: string }[] }).branch_policies ?? [];
  const seen = policies.map((p) => ({ name: p.name, type: p.type ?? 'branch' }));
  if (JSON.stringify(seen) !== JSON.stringify([{ name: 'v*', type: 'tag' }])) throw stop(`The environment npm lets ${JSON.stringify(seen)} deploy, not exactly the tags v*`);
  const rulesets = (await get('rulesets')) as { id: number; name: string }[];
  const found = rulesets.filter((r) => r.name === RULESET);
  if (found.length !== 1) throw stop(`There is ${found.length ? 'more than one' : 'no'} ruleset "${RULESET}"`);
  const ruleset = (await get(`rulesets/${found[0]!.id}`)) as {
    target?: string;
    enforcement?: string;
    conditions?: { ref_name?: { include?: string[]; exclude?: string[] } };
    rules?: { type: string }[];
    bypass_actors?: { actor_type: string; actor_id: number | null }[];
  };
  const types = new Set((ruleset.rules ?? []).map((r) => r.type));
  const wrong = [
    ruleset.target !== 'tag' && `target ${ruleset.target}`,
    ruleset.enforcement !== 'active' && `enforcement ${ruleset.enforcement}`,
    JSON.stringify(ruleset.conditions?.ref_name?.include) !== '["refs/tags/v*"]' && `include ${JSON.stringify(ruleset.conditions?.ref_name?.include)}`,
    (ruleset.conditions?.ref_name?.exclude ?? []).length > 0 && `exclude ${JSON.stringify(ruleset.conditions?.ref_name?.exclude)}`,
    ...['creation', 'update', 'deletion'].filter((t) => !types.has(t)).map((t) => `no rule ${t}`),
    ruleset.bypass_actors?.some((a) => a.actor_type !== ADMIN_ROLE.actor_type || a.actor_id !== ADMIN_ROLE.actor_id) && `bypass ${JSON.stringify(ruleset.bypass_actors)}`,
  ].filter((w): w is string => typeof w === 'string');
  if (wrong.length) throw stop(`The ruleset "${RULESET}" does not hold the v* tags as it should: ${wrong.join(', ')}`);
  return [
    'The environment npm lets only the tags v* deploy',
    `The ruleset "${RULESET}" (${found[0]!.id}) is active on refs/tags/v*: creation, update, deletion${ruleset.bypass_actors ? ', bypass only for admins' : ' (its bypass list is shown only to admins)'}`,
  ];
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

export interface CheckOptions {
  root: string;
  repo: string;
  /** The commit: the tag's (GITHUB_SHA) for a release, the pull request's head for a dry run. */
  sha: string;
  /** The tag's X.Y.Z for a release; a dry run takes package.json's. */
  version: string;
  dryRun: boolean;
  run?: Exec;
  log?: (line: string) => void;
}

/**
 * The step `check` of the release job: GitHub's settings around the release, npm, the artifact, and the tag's commit
 * on main. With dryRun (the job release-dry-run of a pull request) the same without a tag: package.json's version, no
 * check of main, and CI's runs of the pull request's head commit read once, not waited for.
 */
export async function runCheck(o: CheckOptions): Promise<void> {
  const run = o.run ?? exec;
  const log = o.log ?? (() => {});
  for (const line of await checkEnvironment(o.repo, run)) log(line);
  log(`npm ${await checkNpm(run)}`);
  const artifact = await checkArtifact(path.join(o.root, 'dist', 'release'), o.version, run);
  log(`${path.basename(artifact.tarball)}: sha256 ${artifact.sha256}, integrity ${artifact.integrity}, both as npm pack made it`);
  if (o.dryRun) {
    const runs = await ciRuns(o.repo, o.sha, run);
    if (runs === null) throw new Error(`gh api could not read CI's runs of ${o.sha}`);
    log(`CI's runs of ${o.sha}: ${ciVerdict(runs).detail} (read once; a dry run does not wait)`);
    log('Dry run: there is no tag, so the check of main, the wait for CI, the Release and npm do not run');
    return;
  }
  await checkOnMain(`v${o.version}`, o.sha, o.root, run);
  log(`v${o.version} (${o.sha}) is on origin's main`);
}

export interface CiRun {
  event: string;
  status: string;
  conclusion: string | null;
  html_url?: string;
  id?: number;
  head_sha?: string;
}
export type CiState = { state: 'green' | 'pending' | 'red' | 'none'; detail: string };

/**
 * What CI's runs of one commit say about its full run: passed (green), running (pending), failed (red) or none yet.
 * A run of the tag itself (event push) that ended without passing makes it red, even when another full run of the
 * commit passed: the tag's run is the one on exactly what clones get. Re-running it is how it turns green.
 */
export function ciVerdict(runs: CiRun[]): CiState {
  const full = runs.filter((r) => FULL_RUN_EVENTS.includes(r.event));
  const tagFailed = full.filter((r) => r.event === 'push' && r.status === 'completed' && r.conclusion !== 'success');
  if (tagFailed.length) return { state: 'red', detail: `CI's run of the tag did not pass: ${tagFailed.map((r) => `${r.conclusion} ${r.html_url ?? ''}`.trim()).join('; ')}` };
  const passed = full.find((r) => r.status === 'completed' && r.conclusion === 'success');
  if (passed) return { state: 'green', detail: `CI's full run passed (${passed.event}): ${passed.html_url ?? ''}`.trim() };
  const running = full.filter((r) => r.status !== 'completed');
  if (running.length) return { state: 'pending', detail: `CI's full run is ${running.map((r) => `${r.status} (${r.event})`).join(', ')}` };
  if (!full.length) return { state: 'none', detail: "CI has no full run of this commit yet (a pull request's run is not one)" };
  return { state: 'red', detail: `CI's full run did not pass: ${full.map((r) => `${r.event} ${r.conclusion} ${r.html_url ?? ''}`.trim()).join('; ')}` };
}

async function workflowRuns(run: Exec, endpoint: string): Promise<CiRun[] | null> {
  const ran = await run('gh', ['api', endpoint]);
  if (ran.code !== 0) return null;
  try {
    const runs = (JSON.parse(ran.stdout) as { workflow_runs?: unknown }).workflow_runs;
    if (!Array.isArray(runs)) throw new Error('no workflow_runs');
    return runs as CiRun[];
  } catch {
    throw new Error(`gh api said something this script cannot read: ${ran.stdout.slice(0, 200)}`);
  }
}

/**
 * CI's runs (ci.yml) of one commit, from the API; null when gh did not answer, or answered for one list only and that one has no run of the tag. Throws on an answer it cannot
 * read. GitHub's filtered run lists (head_sha, event, branch) lag behind the unfiltered one (v1.0.5: 0 runs for
 * minutes after the tag's run had ended), so the answer is the filtered list joined with the newest runs, unfiltered,
 * matched on head_sha here. A run that either list shows counts.
 */
export async function ciRuns(repo: string, sha: string, run: Exec = exec): Promise<CiRun[] | null> {
  const base = `repos/${repo}/actions/workflows/ci.yml/runs`;
  const filtered = await workflowRuns(run, `${base}?head_sha=${sha}&per_page=100`);
  const latest = await workflowRuns(run, `${base}?per_page=100`);
  const mine = (latest ?? []).filter((r) => r.head_sha === sha);
  const seen = new Set(mine.map((r) => r.id).filter((id) => id !== undefined));
  const joined = [...mine, ...(filtered ?? []).filter((r) => r.id === undefined || !seen.has(r.id))];
  // A list gh could not read may have held the tag's run: an empty answer is then not "none", ask again.
  if ((filtered === null || latest === null) && !joined.length) return null;
  return joined;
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
    const runs = await ciRuns(o.repo, o.sha, run);
    const verdict: CiState = runs === null ? { state: 'pending', detail: 'gh api did not answer; asking again' } : ciVerdict(runs);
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
  /** How often to ask the registry for the published version before giving up: 31 asks 30 s apart are 15 minutes. */
  tries?: number;
  /** The wait between two asks. */
  pollMs?: number;
}

/** Where a maintainer approves a staged version: npm's own words for it (docs.npmjs.com/staged-publishing). */
const APPROVE = 'approve it on npmjs.com (your account, Staged Packages, Approve) or with npm stage approve <stage-id>, which asks for 2FA';

/**
 * Whether npm publish's own output says the version was staged for approval rather than published. npm does not
 * document a fixed line for it, so this reads its words: "stage"/"staged" together with "approv" or "npm stage".
 */
export function stagedForApproval(output: string): boolean {
  return /\bstag(?:e|ed|ing)\b/i.test(output) && /approv|npm stage\b/i.test(output);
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
  const output = `${published.stdout}\n${published.stderr}`.trim();
  if (output) log(`npm publish said: ${said(published)}`);
  const rerun = 'Then re-run this job: it finds the version on npm with this tarball and publishes nothing twice.';
  if (stagedForApproval(output)) {
    throw new Error(`npm staged ${spec} for approval instead of publishing it: nobody can install it until a maintainer ${APPROVE}. ${rerun}`);
  }
  // The registry takes minutes to show a new version: 1.0.3 and 1.0.4 showed 2 to 3 minutes after a wait of 2.5 gave up.
  const tries = o.tries ?? 31;
  const pollMs = o.pollMs ?? 30_000;
  for (let i = 1; i <= tries; i++) {
    const after = npmDecision(o.artifact.integrity, await registryIntegrity(o.version, run));
    if (after === 'done') {
      log(`Published ${spec}; npm's dist.integrity is this tarball's (${o.artifact.integrity})`);
      return 'published';
    }
    if (after === 'mismatch') throw new Error(`npm publish of ${spec} went through, and npm's dist.integrity is not this tarball's (${o.artifact.integrity})`);
    if (i < tries) {
      if (i % 4 === 0) log(`npm does not show ${spec} yet, ${minutes(i * pollMs)} after the publish; waiting up to ${minutes((tries - 1) * pollMs)}`);
      await sleep(pollMs);
    }
  }
  throw new Error(
    `npm publish of ${spec} went through, and npm still did not show the version after ${minutes((tries - 1) * pollMs)} (${tries} asks). ` +
      `If npmjs.com lists it under Staged Packages, it waits for approval: ${APPROVE}. Otherwise the registry is slow: wait, check npm view ${spec}. ${rerun}`,
  );
}

const minutes = (ms: number): string => (ms < 60_000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60_000)} minute${Math.round(ms / 60_000) === 1 ? '' : 's'}`);

// Run as a step of the release job. The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, '..');
  const [step = '', ...options] = process.argv.slice(2);
  const dryRun = options.includes('--dry-run');
  const ref = process.env.GITHUB_REF ?? '';
  const repo = process.env.GITHUB_REPOSITORY ?? '';
  // A dry run is a pull request's: its head commit (HEAD_SHA), not the merge commit GitHub runs it on.
  const sha = (dryRun && process.env.HEAD_SHA) || process.env.GITHUB_SHA || '';
  const log = (line: string) => console.log(line);
  try {
    if (options.some((option) => option !== '--dry-run') || (dryRun && step !== 'check')) throw new Error(`node scripts/publish.ts check [--dry-run] | wait-ci | github-release | npm (not ${process.argv.slice(2).join(' ')})`);
    const version = dryRun ? (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }).version : releaseVersion(ref);
    if (!version) throw new Error(`${ref || 'GITHUB_REF (unset)'} is not a release tag vX.Y.Z; the release job runs on a pushed v* tag only`);
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('GITHUB_REPOSITORY and GITHUB_SHA are not set as GitHub Actions sets them');
    const dir = path.join(root, 'dist', 'release');
    if (step === 'check') {
      await runCheck({ root, repo, sha, version, dryRun, log });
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
