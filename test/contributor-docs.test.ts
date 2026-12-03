// The rules for contributors and their agents: AGENTS.md, the one-line CLAUDE.md, the commit
// format, what CONTRIBUTING says CI runs (against ci.yml), the pull request template and the contact addresses.
// Every command and path AGENTS.md names must exist, and nothing personal to the maintainer may be in it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findPrivate } from './private-words.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (file: string) => readFileSync(`${root}${file}`, 'utf8');
const agents = read('AGENTS.md');
const contributing = read('CONTRIBUTING.md');
const flat = (text: string) => text.replace(/\s+/g, ' ');
const SUBJECT = /^\[[A-Z][A-Za-z]*(?: [A-Za-z]+)*\] [A-Z][^\n]*$/;

describe('AGENTS.md and CLAUDE.md', () => {
  it('has a CLAUDE.md that only imports AGENTS.md, so Claude Code and the other tools read one file', () => {
    assert.equal(read('CLAUDE.md'), '@AGENTS.md\n');
  });

  it('keeps CLAUDE.local.md out of git', () => {
    assert.ok(read('.gitignore').split('\n').includes('CLAUDE.local.md'));
  });

  it('is short, and starts with its own name', () => {
    assert.ok(agents.startsWith('# AGENTS.md\n'));
    assert.ok(agents.split('\n').length <= 60, 'at most 60 lines');
  });

  it('names only npm scripts that package.json has', () => {
    const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;
    const used = [...agents.matchAll(/npm run ([a-z:-]+)/g)].map((m) => m[1]!);
    assert.ok(used.length >= 6, used.join(' '));
    for (const name of used) assert.ok(name in scripts, `npm run ${name}`);
    assert.ok('test' in scripts, 'npm test');
  });

  it('names only files and folders that exist', () => {
    const paths = [...agents.matchAll(/`((?:src|test|docs|scripts|public|bin|skills|reviewers|\.github)\/[^`\s<>*]*|[A-Z][A-Z_]*\.md|package\.json)`/g)].map((m) => m[1]!);
    assert.ok(paths.length >= 12, paths.join(' '));
    for (const p of paths.filter((q) => !q.endsWith('.local.txt'))) assert.ok(existsSync(`${root}${p.replace(/\/$/, '')}`), p);
    for (const p of ['test/fixtures/*.recorded.*', 'test/private-words.local.txt']) assert.ok(agents.includes(p), p);
    // The helpers it tells an agent to use are in the file it names.
    const helpers = read('test/helpers.ts');
    for (const fn of ['scratch', 'startBulbboard']) assert.match(helpers, new RegExp(`export (async )?function ${fn}\\(`));
  });

  it('states the commit format, and the same one as CONTRIBUTING', () => {
    assert.match(agents, /`\[Area\] Imperative summary`/);
    assert.match(agents, /e\.g\. `\[Tasks\] Make Tasks more simple`/);
    assert.match(agents, /An agent never signs off in its own name/);
  });

  it('holds nothing that is the maintainer\'s own: no decision or task ids, accounts, private repos, languages or machine guardrails', () => {
    for (const word of [/\bd\d{1,3}\b/, /\bt\d{2,3}\b/, /dawidflo/i, /\/Users\//, /[ąćęłńóśźż]/i, /orchestrator/i, /worktree/i]) {
      assert.doesNotMatch(agents, word);
    }
    // The maintainer's private project and tool names are not spelled out here: each person lists their
    // own in test/private-words.local.txt (git-ignored), and this checks the file against that list.
    assert.equal(findPrivate(agents), null, 'a word of test/private-words.local.txt');
  });
});

describe('CONTRIBUTING.md', () => {
  it('gives the commit format, and every example commit message follows it', () => {
    assert.match(flat(contributing), /Commit subjects and pull request titles read `\[Area\] Imperative summary`, the area being the part of the app the change is about: `\[Tasks\] Make Tasks more simple`/);
    const messages = [...contributing.matchAll(/git commit [^\n]*-m "([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(messages.length >= 1);
    for (const message of messages) assert.match(message, SUBJECT);
    assert.ok(SUBJECT.test('[Tasks] Make Tasks more simple'));
    assert.ok(!SUBJECT.test('Say what changed'));
  });

  it('tells agents and contributors to check the effect of a change everywhere it shows, with the new repo example', () => {
    const effect = /check(?:s)? the effect of the change in every place it should show[^]*adds a repo also checks the repo appears in the list, the board, the counters and the stored file/;
    assert.match(flat(agents), effect);
    assert.match(flat(read('docs/testing.md')), /asserts the observable effect of the change in every place it should show[^]*A test that adds a repo does not stop at "it was added": it checks that the repo appears in the list, the board, the counters and the stored file/);
  });

  it('says what CI runs, and each part of it is in ci.yml', () => {
    const text = flat(contributing);
    assert.doesNotMatch(text, /CI runs the tests and the typecheck/);
    const ci = read('.github/workflows/ci.yml');
    /** The text of one job of ci.yml: from its key to the next job's (or the next section comment). */
    const job = (id: string): string => new RegExp(`^  ${id}:\\n[^]*?(?=^  [\\w-]+:\\n|^  # ----|(?![^]))`, 'm').exec(ci)?.[0] ?? '';
    const claims: Array<[RegExp, RegExp]> = [
      [/the typecheck/, /npm run typecheck/],
      // The unit tests on both Node versions, in gate mode (CI is set); no page test among them.
      [/the unit tests on Node 24\.3 and 24/, /node: \['24\.3\.0', '24'\][^]*run: npm run test:unit/],
      [/a dry run of the mutation list/, /mutation-check\.ts --dry/],
      [/the demo build/, /build-demo\.ts/],
      // Only on a Mac, and in the gate only when mac/ changed (select says so).
      [/a Swift typecheck of the Mac app when `mac\/` changed/, /mac-app:[^]*needs\.select\.outputs\.mac == 'true'[^]*runs-on: macos-latest[^]*swiftc -typecheck/],
      // The pull request gate: the page tests the change reaches, once each, and the Chromium smoke.
      [/the page tests the change can reach \(`npm run test:diff`\)/, /pages-diff:[^]*merge_group[^]*runs-on: ubuntu-latest[^]*node scripts\/test-diff\.ts --base "\$BASE" --once --only e2e/],
      [/the visual specs of the areas the change touches, in Chromium/, /select:[^]*node scripts\/visual-select\.ts --base "\$BASE"[^]*visual-pr:[^]*needs: select[^]*runs-on: macos-26[^]*--project chromium/],
      // The full run: every page test in shards, the visual tests in both browsers in shards.
      [/every page test/, /pages:[^]*run: npm run test:e2e -- --shard=/],
      [/the visual tests in Chromium and WebKit on macOS 26, in three shards/, /visual-shard:[^]*runs-on: macos-26[^]*shard: \[1, 2, 3\][^]*playwright install chromium webkit[^]*npm run test:visual/],
      // The one check the ruleset requires: it needs every job, runs (and fails) when one failed, and names what the tier needs.
      [/one required check, `CI gate`/, /gate:\s+#[^]*needs: \[plan, unit, mac-app, pages-diff, select, visual-pr, pages, visual-shard\]\s+if: \$\{\{ !cancelled\(\) && github\.event\.action != 'closed' \}\}[^]*name: CI gate[^]*PLAN_SKIP" = true[^]*pull_request\|merge_group\) required="unit mac-app pages-diff select visual-pr"[^]*required="unit mac-app pages visual"[^]*\[ "\$SELECT_MODE" = none \] && want=skipped[^]*\[ "\$result" = "\$want" \]/],
      // A failed full run on main opens the issue, with the permission on that job alone.
      [/opens the issue "main is red"/, /main-red:[^]*github\.ref == 'refs\/heads\/main'[^]*permissions:\s+issues: write[^]*--title "main is red"/],
    ];
    for (const [said, done] of claims) {
      assert.match(text, said);
      assert.match(ci, done, `ci.yml does not do: ${said}`);
    }
    // A pull request's gate starts at once: the free plan runs 5 macOS jobs and 20 Ubuntu jobs, so the unit tests and the
    // page tests of the change run on Ubuntu there (and on a Mac in the full run), and a push to main starts no full run:
    // the nightly one, a tag and a manual run do.
    assert.match(job('unit'), /runs-on: \$\{\{ \(github\.event_name == 'pull_request' \|\| github\.event_name == 'merge_group'\) && 'ubuntu-latest' \|\| 'macos-latest' \}\}/);
    assert.match(job('pages-diff'), /runs-on: ubuntu-latest/);
    // apt's mirrors time out now and then: what the Ubuntu jobs install from them is tried up to 3 times. The page tests run in
    // Playwright's image (browsers inside) and add only make and g++ for node-pty's build, each try cut off by timeout, before npm ci.
    // Git refuses the container's workspace (another owner) unless it is marked safe, and the step comes before the first use of git.
    assert.match(job('pages-diff'), /fetch-depth: 0\n[^]*- run: git config --global --add safe\.directory "\$GITHUB_WORKSPACE"\n[^]*- run: npm ci[^]*test-diff\.ts/);
    assert.match(job('pages-diff'), /for try in 1 2 3; do\n\s+timeout \d+ sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends make g\+\+' && exit 0[^]*sleep \d+\n\s+done\n\s+exit 1\n\s+- run: npm ci/);
    assert.match(job('unit'), /for try in 1 2 3; do\n\s+sudo apt-get update -qq && sudo apt-get install -y -qq zsh && exit 0[^]*sleep \d+\n\s+done\n\s+exit 1/);
    assert.match(ci, /^  push:\n(?:    #.*\n)*    tags: \['v\*'\]\n(?!    branches)/m, 'a push starts CI for a v* tag only, never for main');
    assert.doesNotMatch(ci, /branches: \[main\]/);
    assert.match(ci, /^  schedule:\n(?:    #.*\n)*    - cron: '\d+ \d+ \* \* \*'\n/m, 'the nightly run');
    assert.match(job('plan'), /if: \$\{\{ github\.event_name == 'schedule' \|\| startsWith\(github\.ref, 'refs\/tags\/v'\) \}\}[^]*--workflow ci\.yml --commit "\$SHA" --status success/, 'the nightly run and a tag\'s are skipped when a full run already passed on the commit');
    // Every job of the full run waits for plan without being skipped by it on the other events.
    for (const id of ['unit', 'mac-app', 'pages', 'visual-shard']) assert.match(job(id), /!cancelled\(\)[^]*needs\.plan\.outputs\.skip != 'true'/, id);
    // Runs that no longer matter end by themselves: a push, and merging or closing, cancel a pull request's run; a newer nightly or manual run cancels the older.
    assert.match(text, /A new push to a pull request, and merging or closing it, cancels its running CI, and a newer nightly or manual run cancels the older of its own kind/);
    assert.match(ci, /types: \[opened, synchronize, reopened, closed\][^]*concurrency:\s+group: ci-\$\{\{ github\.event_name \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\s+cancel-in-progress: true/);
    // Every job skips the event that only cancels (a closed pull request), the gate included.
    const jobs = ci.split(/^  (?=[\w-]+:\n)/m).filter((j) => /^[\w-]+:\n/.test(j) && !j.startsWith('concurrency'));
    for (const one of jobs.filter((j) => /^(?:unit|mac-app|pages-diff|select|visual-pr|gate):/.test(j))) assert.match(one, /github\.event\.action != 'closed'/, one.split('\n')[0]);
    assert.match(read('.github/workflows/package.yml'), /types: \[opened, synchronize, reopened, closed\][^]*if: \$\{\{ github\.event\.action != 'closed' \}\}[^]*cancel-in-progress: true/);
    // Read-only by default; the one write permission is the issue job's.
    assert.match(ci, /^permissions:\n  contents: read\n/m);
    assert.equal(ci.match(/issues: write/g)?.length, 1);
    assert.doesNotMatch(read('docs/testing.md'), /CI is off/, 'docs/testing.md agrees with it');
  });

  // npm trusts package.yml by name (trusted publishing): only its release job, on a pushed v* tag, may publish.
  it('publishes from the release job of package.yml only, which a pushed v* tag starts, after the package job, with the write permissions alone', () => {
    const pkg = read('.github/workflows/package.yml');
    const ci = read('.github/workflows/ci.yml');
    assert.match(flat(contributing), /a tag builds the release package and publishes it only when its full run passed/);
    // The tag starts package.yml itself: a called workflow carries the caller's name, which npm would refuse, and the
    // job in ci.yml that called it was skipped on every tag (a skipped job before it in the chain).
    assert.match(pkg, /^on:\n  push:\n(?:    #.*\n)*    tags: \['v\*'\]\n/m);
    assert.doesNotMatch(pkg, /workflow_call/);
    assert.doesNotMatch(ci, /workflows\/package\.yml/, 'ci.yml no longer calls it');
    const jobs = pkg.split(/^  (?=[\w-]+:\n)/m);
    const release = jobs.find((j) => j.startsWith('release:')) ?? '';
    const packageJob = jobs.find((j) => j.startsWith('package:')) ?? '';
    assert.match(release, /^\s+needs: package\n\s+if: \$\{\{ github\.event_name == 'push' && startsWith\(github\.ref, 'refs\/tags\/v'\) \}\}$/m);
    assert.match(release, /^\s+environment: npm$/m);
    assert.match(release, /permissions:\n\s+contents: write\n\s+id-token: write\n\s+actions: read\n/);
    assert.equal(pkg.match(/id-token: write/g)?.length, 1, 'the OIDC token for this job alone');
    assert.equal(pkg.match(/contents: write/g)?.length, 1);
    assert.doesNotMatch(ci, /id-token: write|contents: write/);
    const code = release.replace(/^\s*#.*\n/gm, '');
    assert.doesNotMatch(code, /npm ci|npm install|cache:/, 'no dependency runs next to the publish token');
    // One pinned Node for the jobs that pack, check and publish: the npm that packs is the npm that publishes.
    assert.match(read('.github/node-version'), /^\d+\.\d+\.\d+\n$/, 'a pinned Node, whose npm can publish with trusted publishing');
    const dryRun = jobs.find((j) => j.startsWith('release-dry-run:')) ?? '';
    for (const [name, job] of [['package', packageJob], ['release', release], ['release-dry-run', dryRun]] as const) {
      assert.match(job, /actions\/setup-node@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+node-version-file: \.github\/node-version\n/, name);
    }
    assert.doesNotMatch(pkg, /^\s+node-version:/m, 'no Node of its own anywhere else');
    assert.match(release, /persist-credentials: false/);
    // The check reads GitHub's settings (the environment's policy, the tag ruleset) with the job's token.
    assert.match(release, /env:\n\s+GH_TOKEN: \$\{\{ github\.token \}\}\n\s+run: node scripts\/publish\.ts check\n/);
    // A pull request runs the same checks without a tag, and can publish nothing.
    assert.match(dryRun, /^\s+needs: package\n\s+if: \$\{\{ github\.event_name == 'pull_request' && github\.event\.action != 'closed' \}\}$/m);
    assert.match(dryRun, /permissions:\n\s+contents: read\n\s+actions: read\n/);
    assert.doesNotMatch(dryRun.replace(/^\s*#.*\n/gm, ''), /environment:|id-token|contents: write/);
    assert.match(dryRun, /actions\/download-artifact@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+name: bulbboard-release\n[^]*HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}\n\s+run: node scripts\/publish\.ts check --dry-run\n/);
    const steps = ['check', 'wait-ci', 'github-release', 'npm'].map((step) => release.indexOf(`run: node scripts/publish.ts ${step}\n`));
    assert.ok(steps.every((at) => at > 0), `every step is there: ${steps.join(',')}`);
    assert.deepEqual([...steps].sort((a, b) => a - b), steps, 'in order: checks, CI, the Release, npm last');
    assert.match(release, /actions\/download-artifact@[0-9a-f]{40} # v[\d.]+\n\s+with:\n\s+name: bulbboard-release\n/);
    // The package job tries the publish of the tarball it built, on both legs, and publishes nothing.
    assert.match(packageJob, /os: \[macos-26, ubuntu-latest\][^]*run: npm publish "dist\/release\/bulbboard-\$\(node -p 'require\("\.\/package\.json"\)\.version'\)\.tgz" --dry-run --force --ignore-scripts --access public\n/);
    assert.doesNotMatch(packageJob, /id-token|environment:/);
    // The smoke install runs code from the registry: it comes after the upload of the artifact, as a step of its own.
    const order = ['run: npm run package -- --no-smoke', 'run: npm publish "dist/release/', 'actions/upload-artifact@', 'run: npm run package -- --smoke-only\n'].map((s) => packageJob.indexOf(s));
    assert.ok(order.every((at) => at > 0), `every step is there: ${order.join(',')}`);
    assert.deepEqual([...order].sort((a, b) => a - b), order, 'pack, dry run, upload, then the smoke install');
  });

  it('pins every action of the workflows to a full commit SHA, with its version in a comment, so a moved tag runs no new code', () => {
    const SHA = /^\s*(?:- )?uses:\s+[\w.-]+\/[\w./-]+@[0-9a-f]{40}\s+# v\d+(?:\.\d+)*\s*$/;
    /** The `uses:` lines of a workflow that are not pinned (a path inside this repository, ./, is no tag). */
    const unpinned = (text: string) => text.split('\n').filter((line) => /^\s*(?:- )?uses:\s/.test(line) && !/^\s*(?:- )?uses:\s+\.\//.test(line) && !SHA.test(line));
    const files = readdirSync(`${root}.github/workflows`).filter((name) => /\.ya?ml$/.test(name));
    assert.ok(files.length >= 3, 'the workflows are found');
    for (const file of files) assert.deepEqual(unpinned(read(`.github/workflows/${file}`)), [], file);
    const sha = '11d5960a326750d5838078e36cf38b85af677262';
    assert.equal(unpinned(`      - uses: actions/checkout@v4`).length, 1, 'a tag alone is refused');
    assert.equal(unpinned(`      - uses: actions/checkout@${sha}`).length, 1, 'a SHA with no version beside it is refused');
    assert.equal(unpinned(`      - uses: actions/checkout@${sha.slice(0, 7)} # v4.4.0`).length, 1, 'a short SHA is refused');
    assert.equal(unpinned(`      - uses: actions/checkout@${sha} # v4.4.0\n        uses: actions/deploy-pages@${sha} # v4.0.5`).length, 0, 'a pinned one passes, in a list item or a key');
    assert.match(read('.github/dependabot.yml'), /package-ecosystem: github-actions\s+directory: \/\s+schedule:\s+interval: weekly/, 'Dependabot moves the pins by pull request, weekly');
    assert.match(
      read('.github/dependabot.yml'),
      /interval: weekly\s+ignore:\s+- dependency-name: "\*"\s+update-types: \["version-update:semver-major"\]\s*$/,
      'minor and patch releases only: a major version of any action is taken by hand',
    );
  });

  it('names npm run test:diff, which exists, in the commands and in the pull request template', () => {
    assert.ok('test:diff' in JSON.parse(read('package.json')).scripts);
    assert.match(contributing, /^npm run test:diff /m);
    assert.match(read('.github/pull_request_template.md'), /`npm run typecheck` and `npm run test:diff` pass/);
  });
});

describe('the pull request template', () => {
  it('hints at the title format with an example that follows it', () => {
    const hint = /<!-- Title: \[Area\] Imperative summary, e\.g\. (\[[^\]]+\] [^>]+?) -->/.exec(read('.github/pull_request_template.md'));
    assert.ok(hint, 'the hint is there');
    assert.match(hint[1]!, SUBJECT);
  });
});

describe('what the docs say about CI and the release gate', () => {
  it('say CI runs on this repository after the push, and that the release gate is local', () => {
    assert.match(flat(read('docs/updates.md')), /The release gate is local\. CI \(`\.github\/workflows\/ci\.yml`\) runs on this repository too, after the push/);
    // No file speaks of a private repository, or of CI being off, or of the package job as never run.
    for (const file of ['docs/updates.md', 'docs/security-model.md', 'docs/testing.md', 'scripts/release.ts', 'test/release.test.ts', '.github/workflows/package.yml']) {
      assert.doesNotMatch(read(file), /while CI is off|when CI is on|Until it is on again|off in the private|private repositor|Written, never run/, file);
    }
    assert.match(flat(read('docs/security-model.md')), /CI then runs on the pushed commit/);
    assert.match(read('scripts/release.ts'), /'  1\. the local release gate in docs\/release\.md, on this commit \(if it fails, undo this release as it says there\)'/);
    assert.match(flat(read('docs/testing.md')), /CI runs the pull request gate's unit tests and page tests on Ubuntu[^]*and the package job/);
    // The package part of that sentence is true: package.yml has an ubuntu leg.
    assert.match(read('.github/workflows/package.yml'), /os: \[macos-26, ubuntu-latest\]/);
  });
});

describe('the contact addresses', () => {
  it('are security@bulbboard.com for a security report and hello@bulbboard.com for a conduct report, with no placeholder left', () => {
    const security = read('SECURITY.md');
    const conduct = read('CODE_OF_CONDUCT.md');
    assert.match(security, /\[security@bulbboard\.com\]\(mailto:security@bulbboard\.com\)/);
    assert.match(conduct, /\[hello@bulbboard\.com\]\(mailto:hello@bulbboard\.com\)/);
    assert.doesNotMatch(security, /SECURITY CONTACT|to be filled in/);
    assert.doesNotMatch(conduct, /CONDUCT CONTACT|to be filled in/);
    assert.doesNotMatch(security, /hello@bulbboard/);
    assert.doesNotMatch(conduct, /security@bulbboard/);
  });
});
