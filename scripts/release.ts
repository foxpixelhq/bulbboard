// A release in two steps, each on a clean main (or a clean worktree exactly at origin's main, as a worker has) with a
// CHANGELOG.md section for the version and every released section as its tag has it (origin's tags fetched first).
// docs/release.md has the whole flow.
//
//   npm run release -- X.Y.Z         sets the version and commits it on a new branch release-X.Y.Z, for a pull
//                                    request: main takes no direct push. No tag.
//   npm run release -- X.Y.Z --tag   once that pull request is merged: makes the tag vX.Y.Z on the merge commit,
//                                    where main is on origin.
//
// It pushes nothing. Pushing the tag is the release: package.yml then makes the GitHub Release and publishes
// to npm, once CI's full run of the commit passed. A tag on origin is never moved: a fix is a new patch version.
import { realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from '../src/parsers/errors.ts';
import { type Runner, type RunResult, run } from '../src/run.ts';
import { recordCounts } from './test-counts.ts';
import { markRelease } from '../src/restartBlockers.ts';
import { changelogSection } from './publish.ts';
import { GIT_ENV, insecureTransport } from '../src/gitSafe.ts';
import {
  FETCH_ORIGIN,
  ORIGIN_TAGS,
  type Version,
  compareVersions,
  type ChangelogSection,
  firstLine,
  hasSecurityGroup,
  packageVersion,
  parseChangelog,
  parseVersion,
  tagVersion,
  versionText,
} from '../src/updates.ts';

export interface ReleaseOptions {
  root: string;
  version: string;
  run: Runner;
  /** YYYY-MM-DD, for an Unreleased section that becomes this version. */
  today: string;
  /** --tag: tag the merged release commit where origin's main is, instead of preparing the release commit. */
  tag?: boolean;
}

/** `warning`: origin's tags could not be fetched, so the changelog was checked against the clone's tags only. */
export type ReleaseResult = { ok: true; tag: string; message: string; warning?: string } | { ok: false; message: string; warning?: string };

const fail = (message: string, warning?: string): ReleaseResult => (warning ? { ok: false, message, warning } : { ok: false, message });

/**
 * Fetches origin's main and release tags into refs/bulbboard/origin-tags, as the update check does (your
 * own refs/tags stay as they are). Returns a warning when it could not, or null; a clone with no origin
 * has nothing to fetch. A transport without authentication is not fetched from at all.
 */
export async function fetchOriginTags(root: string, run: Runner): Promise<string | null> {
  const fallback = 'CHANGELOG.md was checked against the tags this clone has.';
  const url = await run('git', ['remote', 'get-url', 'origin'], { cwd: root, timeoutMs: 30_000 });
  if (url.code !== 0 || url.stdout.trim() === '') return null;
  const scheme = insecureTransport(url.stdout.trim());
  if (scheme) return `origin is reached over ${scheme}://, which has no authentication, so its tags were not fetched; ${fallback}`;
  const fetched = await run('git', FETCH_ORIGIN, { cwd: root, timeoutMs: 60_000, env: GIT_ENV });
  if (fetched.code === 0) return null;
  const why = fetched.timedOut ? 'origin did not answer in time' : firstLine(fetched).replace(/[.\s]+$/, '');
  return `Could not fetch origin's release tags (${why}), so ${fallback}`;
}

const quote = (line: string | undefined): string =>
  line === undefined ? '(end of section)' : JSON.stringify(line.length > 100 ? `${line.slice(0, 99)}…` : line);

export interface ChangedSection {
  version: string;
  /** What `git show <rev>:CHANGELOG.md` takes to read the section as released. */
  rev: string;
  message: string;
}

/**
 * The released sections of `changelog` that are no longer what their tag vX.Y.Z has, newest first. A tag
 * counts here (refs/tags) and on origin as the server's update check last fetched it
 * (refs/bulbboard/origin-tags). A merge without a conflict can put new entries into a section released
 * while the branch was open; this is what catches it. Throws when git cannot answer, so a tag is never
 * passed unchecked. With `mergedIntoHead`, only tags whose commit is in HEAD's history count: a test run
 * is not failed by a release made on another branch or clone while it runs (the release itself checks all).
 */
export async function changedReleasedSections(root: string, changelog: string, run: Runner, options: { mergedIntoHead?: boolean } = {}): Promise<ChangedSection[]> {
  const after = await changelogAfter(root);
  const git = async (...args: string[]) => {
    const result = await run('git', args, { cwd: root, timeoutMs: 30_000 });
    if (result.spawnError) throw new Error(`git did not start: ${result.spawnError}`);
    if (result.timedOut) throw new Error(`git ${args[0]} did not finish within 30 s.`);
    if (result.truncated) throw new Error(`git ${args[0]} gave more output than it can read.`);
    return result;
  };
  // Each tag with the commit it names, in one call: the ref's own object, or for an annotated tag the
  // object the tag points at. Only a tag of a tag still needs a rev-parse. (One git process per tag made
  // this check take minutes on a busy Mac.)
  const refs = await git('for-each-ref', '--format=%(refname)%09%(objecttype)%09%(objectname)%09%(*objecttype)%09%(*objectname)', ...(options.mergedIntoHead ? ['--merged', 'HEAD'] : []), 'refs/tags/', `${ORIGIN_TAGS}/`);
  if (refs.code !== 0) throw new Error(`git for-each-ref did not work: ${refs.stderr.trim() || refs.stdout.trim()}`);
  const tags: { version: Version; name: string; ref: string; commit: string }[] = [];
  // Your own tags first, so a tag both here and on origin is named as yours (git show v0.4.0:CHANGELOG.md).
  const local = (ref: string) => (ref.startsWith('refs/tags/') ? 0 : 1);
  const lines = refs.stdout.split('\n').filter(Boolean).map((line) => line.split('\t'));
  for (const [ref = '', type, object, peeledType, peeled] of lines.sort((a, b) => local(a[0] ?? '') - local(b[0] ?? ''))) {
    const name = ref.slice(ref.startsWith('refs/tags/') ? 'refs/tags/'.length : ORIGIN_TAGS.length + 1);
    const version = tagVersion(name);
    if (!version) continue;
    // A release up to bulbboard.changelogAfter is history this CHANGELOG.md no longer keeps.
    if (after && compareVersions(version, after) <= 0) continue;
    const commit =
      type === 'commit'
        ? (object ?? '')
        : peeledType === 'commit'
          ? (peeled ?? '')
          : peeledType === 'tag'
            ? (await git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`)).stdout.trim()
            : '';
    // The same tag here and on origin is checked once.
    if (commit && !tags.some((t) => t.name === name && t.commit === commit)) tags.push({ version, name, ref, commit });
  }
  tags.sort((a, b) => compareVersions(b.version, a.version));

  // The changelog at each tag, a few git processes at a time.
  const shows: RunResult[] = new Array(tags.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, tags.length) }, async () => {
      while (next < tags.length) {
        const i = next++;
        shows[i] = await git('show', `${tags[i]!.commit}:CHANGELOG.md`);
      }
    }),
  );
  const changed: ChangedSection[] = [];
  for (const [at, { version, name, ref }] of tags.entries()) {
    const v = versionText(version);
    const shown = shows[at]!;
    // A tag without a changelog, or one that never described itself, has nothing to keep.
    const sealed = shown.code === 0 ? changelogSection(shown.stdout, v) : null;
    const now = changelogSection(changelog, v);
    if (sealed === null || now === sealed) continue;
    const mine = local(ref) === 0;
    const tag = mine ? `tag ${name}` : `origin's tag ${name}`;
    const rev = mine ? name : ref;
    if (now === null) {
      changed.push({ version: v, rev, message: `[${v}] is gone from CHANGELOG.md; ${tag} has it.` });
      continue;
    }
    const was = sealed.split('\n');
    const is = now.split('\n');
    let i = 0;
    while (was[i] === is[i]) i++;
    changed.push({ version: v, rev, message: `[${v}] differs from ${tag} at line ${i + 1} of the section. Here: ${quote(is[i])} At the tag: ${quote(was[i])}.` });
  }
  return changed;
}

/**
 * package.json's bulbboard.changelogAfter: CHANGELOG.md keeps only the releases after this version, the history
 * before it being one paragraph (the public repository starts there). Null without one, as on a full history.
 */
async function changelogAfter(root: string): Promise<Version | null> {
  try {
    const pkg: unknown = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    const own = isRecord(pkg) && isRecord(pkg.bulbboard) ? pkg.bulbboard.changelogAfter : undefined;
    return typeof own === 'string' ? parseVersion(own) : null;
  } catch {
    return null;
  }
}

/**
 * The newest version, up to `upto`, whose changelog section lists something under Security (the rule is
 * `hasSecurityGroup`: an empty group does not count). What package.json had (`carried`) counts as well when it is
 * a plain X.Y.Z up to `upto`, so a release without a Security group keeps the older fix, and the field never drops
 * below a real earlier fix. A carried value above `upto` is no fix of any release up to it: it is not a candidate
 * (the caller drops it), so the field is never written above the version released. Null when there is none.
 */
function newestSecurityFix(sections: ChangelogSection[], upto: Version, carried: string | null): string | null {
  const candidates = [...sections.filter((s) => hasSecurityGroup([s])).map((s) => parseVersion(s.version)), carried === null ? null : parseVersion(carried)];
  const found = candidates.filter((v): v is Version => v !== null && compareVersions(v, upto) <= 0).sort((a, b) => compareVersions(b, a));
  return found.length ? versionText(found[0]!) : null;
}

/**
 * Makes the release. While it runs, a mark in the clone's git folder (src/restartBlockers.ts, RELEASE_MARK) tells a
 * server that runs from this clone to wait with its restart onto the newer build until the release commit and tag are made.
 */
export async function release(options: ReleaseOptions): Promise<ReleaseResult> {
  const gitDir = await options.run('git', ['rev-parse', '--path-format=absolute', '--git-dir'], { cwd: options.root, timeoutMs: 30_000 });
  const unmark = gitDir.code === 0 && gitDir.stdout.trim() ? markRelease(gitDir.stdout.trim()) : () => {};
  try {
    return await releaseSteps(options);
  } finally {
    unmark();
  }
}

async function releaseSteps({ root, version, run, today, tag: tagging = false }: ReleaseOptions): Promise<ReleaseResult> {
  const next = parseVersion(version);
  if (!next) return fail(`"${version}" is not a version. Give X.Y.Z, for example 0.3.0.`);
  const tag = `v${version}`;
  const releaseBranch = `release-${version}`;
  const git = (...args: string[]) => run('git', args, { cwd: root, timeoutMs: 30_000 });
  const exists = async (ref: string) => (await git('rev-parse', '--quiet', '--verify', ref)).code === 0;

  // On main, as always; anywhere else (a worker's worktree, whose main is the main checkout's) only at the commit
  // origin's main is at, checked once it is fetched below, so the release branch holds nothing but the release.
  const branch = await git('symbolic-ref', '--quiet', '--short', 'HEAD');
  const onBranch = branch.code === 0 ? branch.stdout.trim() : null;
  const onMain = onBranch === 'main';
  const here = onMain ? 'main' : `This checkout (${onBranch ?? 'a detached HEAD'})`;
  const start = (await git('rev-parse', 'HEAD')).stdout.trim();
  const status = await git('status', '--porcelain', '--untracked-files=no');
  if (status.code !== 0 || status.stdout.trim() !== '') return fail(`${here} has uncommitted changes. Commit or stash them first.`);
  if (await exists(`refs/tags/${tag}`)) return fail(`The tag ${tag} already exists.`);
  if (!tagging && (await exists(`refs/heads/${releaseBranch}`))) {
    return fail(`The branch ${releaseBranch} already exists. Once its pull request is merged, tag it: npm run release -- ${version} --tag`);
  }

  const pkgFile = path.join(root, 'package.json');
  const lockFile = path.join(root, 'package-lock.json');
  const pkgText = await readFile(pkgFile, 'utf8');
  const current = packageVersion(pkgText);
  if (!current) return fail('package.json has no X.Y.Z version.');
  if (compareVersions(next, parseVersion(current)!) < 0) return fail(`${version} is lower than the current version ${current}.`);

  // The changelog says what the version changed: its own section, or Unreleased renamed to it.
  const changelogFile = path.join(root, 'CHANGELOG.md');
  let changelog = await readFile(changelogFile, 'utf8').catch(() => null);
  if (changelog === null) return fail('There is no CHANGELOG.md.');
  const warning = (await fetchOriginTags(root, run)) ?? undefined;
  if (await exists(`${ORIGIN_TAGS}/${tag}`)) return fail(`origin has the tag ${tag} already: that version is released. A fix is a new version.`, warning);
  if (!onMain && !tagging) {
    const originMain = warning ? null : (await git('rev-parse', '--quiet', '--verify', 'refs/remotes/origin/main^{commit}')).stdout.trim() || null;
    if (originMain === null) {
      return fail(`${here} is not main, so the release is prepared from the commit origin's main is at, and origin's main could not be fetched.${warning ? ` ${warning}` : ''}`, warning);
    }
    if (start !== originMain) {
      return fail(
        `${here} is at ${start.slice(0, 7)} and origin's main at ${originMain.slice(0, 7)}. Off main, a release is prepared only from origin's main, so its branch holds nothing but the release: git switch --detach origin/main (or a new worktree of it), then run it again.`,
      );
    }
  }
  if (tagging) {
    // The tag goes on the merged release commit, exactly where origin's main is: what clones update to.
    if (warning || !(await exists('refs/remotes/origin/main'))) {
      return fail(`${tag} goes on the commit origin's main is at, and origin's main could not be fetched.${warning ? ` ${warning}` : ''}`, warning);
    }
    const originMain = (await git('rev-parse', 'refs/remotes/origin/main')).stdout.trim();
    if (start !== originMain) {
      const catchUp = onMain ? 'git pull --ff-only' : 'git switch --detach origin/main';
      return fail(`${here} is at ${start.slice(0, 7)} and origin's main at ${originMain.slice(0, 7)}. Merge the release pull request, ${catchUp}, and tag again.`);
    }
    if (current !== version) return fail(`package.json says ${current}, not ${version}: the release pull request (npm run release -- ${version}) is not merged into main yet.`);
  }
  let changed: ChangedSection[];
  try {
    changed = await changedReleasedSections(root, changelog, run);
  } catch (error) {
    return fail(`Could not compare CHANGELOG.md with the release tags: ${(error as Error).message}`, warning);
  }
  if (changed.length) {
    return fail(
      [
        'CHANGELOG.md changes a version that is already released (a merge can do that without a conflict):',
        ...changed.map((c) => `  - ${c.message}`),
        `A released section stays exactly as its tag has it (git show ${changed[0]!.rev}:CHANGELOG.md). Move new entries under [Unreleased], put the section back, commit, and release again.`,
      ].join('\n'),
      warning,
    );
  }
  const sections = parseChangelog(changelog);
  const own = sections.find((s) => s.version === version);
  const unreleased = sections.find((s) => s.version === 'Unreleased');
  const entries = (s: typeof own) => s?.groups.reduce((n, g) => n + g.items.length, 0) ?? 0;
  if (tagging && !own) return fail(`CHANGELOG.md has no [${version}] section: the release pull request (npm run release -- ${version}) is not merged into main yet.`);
  if (own) {
    if (entries(own) === 0) return fail(`The ${version} section of CHANGELOG.md lists no changes.`);
  } else if (entries(unreleased) > 0) {
    changelog = changelog.replace(/^## \[Unreleased\][^\n]*$/m, `## [Unreleased]\n\n## [${version}] - ${today}`);
  } else {
    return fail(`CHANGELOG.md has no section for ${version} and nothing under Unreleased. Write what changed first.`);
  }

  if (tagging) {
    const tagged = await git('tag', '-a', tag, '-m', `Bulbboard ${version}`);
    if (tagged.code !== 0) return fail(`git tag did not work: ${tagged.stderr.trim() || tagged.stdout.trim()}`);
    const head = (await git('rev-parse', '--short', 'HEAD')).stdout.trim();
    return {
      ok: true,
      tag,
      message: [
        `Tagged ${head}, the commit origin's main is at, as ${tag}. Nothing was pushed. To publish it:`,
        `  git push origin ${tag}    (an admin only: the "release tags" ruleset; a tag is never moved, a fix is a new version)`,
        "  From then on clones update to it, and package.yml makes the GitHub Release and publishes to npm once CI's full run of the commit passed.",
        '  Then the Homebrew tap, by hand: docs/release.md',
      ].join('\n'),
    };
  }

  // The release commit goes on a branch of its own, for a pull request: main takes no direct push.
  const switched = await git('switch', '--quiet', '-c', releaseBranch);
  if (switched.code !== 0) return fail(`git switch -c ${releaseBranch} did not work: ${switched.stderr.trim() || switched.stdout.trim()}`, warning);
  const files: string[] = [];
  if (changelog !== (await readFile(changelogFile, 'utf8'))) {
    await writeFile(changelogFile, changelog);
    files.push('CHANGELOG.md');
  }
  // bulbboard.lastSecurityFix travels in the published manifest, so installs that read no changelog can mark a
  // security update. It is settled here, outside the branch that changes the version: a rerun at the same version
  // must also write it when it is missing or stale.
  const pkg = JSON.parse(pkgText) as Record<string, unknown>;
  const fields = isRecord(pkg.bulbboard) ? pkg.bulbboard : {};
  const fix = newestSecurityFix(parseChangelog(changelog), next, typeof fields.lastSecurityFix === 'string' ? fields.lastSecurityFix : null);
  // A value package.json has that no release up to this one can back (above this version, or not an X.Y.Z) is
  // dropped, never published: the field is never above the version it ships in.
  const fixChanged = fix !== (typeof fields.lastSecurityFix === 'string' ? fields.lastSecurityFix : null);
  if (current !== version || fixChanged) {
    pkg.version = version;
    if (fixChanged) {
      const { lastSecurityFix: _old, ...rest } = fields;
      pkg.bulbboard = fix === null ? rest : { ...rest, lastSecurityFix: fix };
    }
    await writeFile(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
    files.push('package.json');
  }
  if (current !== version) {
    const lockText = await readFile(lockFile, 'utf8').catch(() => null);
    if (lockText !== null) {
      const lock = JSON.parse(lockText) as { version?: string; packages?: Record<string, { version?: string }> };
      lock.version = version;
      if (lock.packages?.['']) lock.packages[''].version = version;
      await writeFile(lockFile, `${JSON.stringify(lock, null, 2)}\n`);
      files.push('package-lock.json');
    }
  }
  // The test count at this release (scripts/test-counts.ts), from the last whole `npm test` run on this tree.
  const tree = (await git('rev-parse', 'HEAD^{tree}')).stdout.trim();
  const counts = recordCounts(version, tree, { baseline: path.join(root, 'test', 'test-counts.json'), lastRun: path.join(root, '.cache', 'test-counts.json') });
  if (counts.written) files.push('test/test-counts.json');
  if (!files.length) {
    // Back where it started: in a worktree main is the main checkout's and cannot be switched to.
    await (onBranch ? git('switch', '--quiet', onBranch) : git('switch', '--quiet', '--detach', start));
    await git('branch', '--quiet', '-D', releaseBranch);
    return fail(`package.json and CHANGELOG.md already say ${version}: there is no release commit to make. Once that is on origin's main, tag it: npm run release -- ${version} --tag`, warning);
  }
  const added = await git('add', '--', ...files);
  const subject = `[Release] Bulbboard ${version}`;
  const committed = added.code === 0 ? await git('commit', '--quiet', '--signoff', '-m', subject, '--', ...files) : added;
  if (committed.code !== 0) return fail(`git commit did not work: ${committed.stderr.trim() || committed.stdout.trim()}`);
  return {
    ok: true,
    tag,
    message: [
      `Committed ${subject} (${files.join(', ')}) on the new branch ${releaseBranch}. Nothing was pushed and no tag was made. To publish it, in this order:`,
      '  1. the local release gate in docs/release.md, on this commit (if it fails, undo this release as it says there)',
      `  2. git push -u origin ${releaseBranch}, and a pull request of it into main (main takes no direct push)`,
      `  3. once it is merged: ${onMain ? 'git switch main && git pull --ff-only' : 'git fetch origin main && git switch --detach origin/main'}, then npm run release -- ${version} --tag`,
    ].join('\n'),
    ...(warning || counts.note ? { warning: [warning, counts.note].filter(Boolean).join(' ') } : {}),
  };
}

// Run as a script (npm run release). The same test as import.meta.main.
if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, '..');
  const args = process.argv.slice(2);
  const unknown = args.filter((arg) => arg.startsWith('-') && arg !== '--tag');
  if (unknown.length || args.filter((arg) => !arg.startsWith('-')).length !== 1) {
    console.error(`npm run release -- X.Y.Z [--tag]${unknown.length ? ` (unknown option ${unknown[0]})` : ''}`);
    process.exit(2);
  }
  const version = args.find((arg) => !arg.startsWith('-'))!;
  const local = new Date();
  const today = `${local.getFullYear()}-${String(local.getMonth() + 1).padStart(2, '0')}-${String(local.getDate()).padStart(2, '0')}`;
  const result = await release({ root, version: version.replace(/^v/, ''), run, today, tag: args.includes('--tag') });
  if (result.warning) console.warn(`Warning: ${result.warning}`);
  console.log(result.message);
  process.exitCode = result.ok ? 0 : 1;
}
