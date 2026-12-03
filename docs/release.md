# Releasing a version

A release is a pull request and a tag. Pushing the tag `vX.Y.Z` is the decision to release; from there CI builds the
package, makes the GitHub Release and publishes to npm, without anyone at a terminal. The Homebrew tap is still
updated by hand, after npm. [updates.md](updates.md#versions) has the rules of versions and the changelog, and how
installs learn about a release.

## The steps

1. `npm run release -- X.Y.Z` on a clean `main`, or in a clean worktree at origin's `main` (a worker's: `git switch
   --detach origin/main` there first if it moved) (scripts/release.ts). It turns `## [Unreleased]` of CHANGELOG.md into
   `## [X.Y.Z] - <today>`, sets the version in `package.json` and `package-lock.json`, and commits
   `[Release] Bulbboard X.Y.Z` (signed off) on a new branch `release-X.Y.Z`. No tag, no push.
2. The [local release gate](updates.md#the-local-release-gate) passes on that commit.
3. `git push -u origin release-X.Y.Z` and a pull request of it into `main`: the ruleset of `main` takes no direct
   push. Its CI gate and the Package checks (both legs, with `npm publish --dry-run`, and release-dry-run) run on it.
   Merge it.
4. `git switch main && git pull --ff-only` (in a worktree: `git fetch origin main && git switch --detach origin/main`),
   then `npm run release -- X.Y.Z --tag`. It makes the annotated tag `vX.Y.Z`
   on the merge commit, and refuses unless the checkout is exactly where origin's `main` is, `package.json` says `X.Y.Z`,
   CHANGELOG.md has its section, and neither the clone nor origin has the tag.
5. `git push origin vX.Y.Z`. Only an admin can (the ruleset "release tags", below). From this moment clones update
   to it, and the tag starts `.github/workflows/package.yml` and CI's full run (`ci.yml`) at once.
6. The tap, by hand, once npm has the version: copy `bulbboard.rb` of the `bulbboard-release` artifact (or of
   `npm run package` on the tag) to `foxpixelhq/homebrew-tap/Formula/bulbboard.rb`: scripts/formula.rb.tmpl is the
   tap's formula, test block included, so the diff is only `url` and `sha256`. Then
   `brew audit --strict --online`, `brew install --build-from-source foxpixelhq/tap/bulbboard && brew test bulbboard`,
   and a pull request of it.

A person decides steps 1, 3 (the merge), 5 and 6. Nothing in CI makes a tag or moves one.

## What the tag runs

`package.yml` has two jobs on a `v*` tag:

- **package**, on macOS 26 and on Ubuntu, in this order:
  1. `npm run package -- --no-smoke` (scripts/package.ts) checks that HEAD is the tag and the tree is clean, packs the
     tarball, checks what is in it, and writes its `.sha256`, its `.integrity` (npm pack's own, which must be the
     file's) and the formula.
  2. `npm publish --dry-run` of the tarball.
  3. The macOS leg uploads `dist/release/` as the artifact `bulbboard-release`. Nothing from the registry has run on
     the runner yet (`npm ci --ignore-scripts`).
  4. `npm run package -- --smoke-only` installs a copy of the tarball from a temp folder and runs it (macOS only:
     the package is darwin-only). That install runs the install scripts of dependencies from the registry, which is
     why it comes after the upload: nothing it starts can reach the artifact. The tarball must still match its
     checksums before the copy is made, and the files in `dist/release/` must be unchanged after; the release job
     needs this step to pass.

  On one computer, `npm run package` does all of it in one run, with the same checks around the install.
- **release**, on Ubuntu, after both legs passed (scripts/publish.ts, one step each):
  1. `check`: GitHub's settings around the release are as below (the environment `npm` lets exactly the tags `v*`
     deploy; the ruleset "release tags" is active on `refs/tags/v*` with creation, update and deletion, and its bypass
     list, when GitHub shows it, is the admin role alone). npm is 11.5.1 or newer. The tarball matches its `.sha256`
     and npm pack's `.integrity`, and its `package.json` is `bulbboard@X.Y.Z` with `"os": ["darwin"]`. The tag is
     still on the commit the run is for, and that commit is on origin's `main`.
  2. `wait-ci`: CI's full run of that commit passed. A full run is one of `ci.yml` started by a tag, the nightly
     schedule or by hand; a pull request's run is the lighter gate and does not count. While the tag's own run is
     running (up to about 45 minutes), the job waits for it. It stops at a failed run of the tag (even when another
     full run of the commit passed: re-run the tag's run to go on), at a failed full run with none that passed, at
     no full run after 15 minutes, and after 100 minutes in all. Nothing is published then. It asks GitHub twice
     per round, for the runs of the commit (`head_sha`) and for the newest runs of `ci.yml` unfiltered, and matches
     the commit itself: GitHub's filtered lists showed no run for minutes after the tag's run had ended (1.0.5), and
     "no full run" is only said when neither list has a run of the tag.
  3. `github-release`: `gh release create vX.Y.Z <tgz> <tgz>.sha256 --verify-tag` with the version's CHANGELOG.md
     section as notes. `--verify-tag`: the Release is made for the pushed tag, never for a new one.
  4. `npm`, last: `npm publish <tgz> --provenance --access public --ignore-scripts`, then
     `npm view bulbboard@X.Y.Z dist.integrity` must be the tarball's. The registry takes minutes to show a new version
     (1.0.3 and 1.0.4 showed 2 to 3 minutes after a wait of 2.5 minutes gave up), so the job asks every 30 seconds for up
     to 15 minutes, and prints what `npm publish` said. When npm says it staged the version for approval, or the wait
     ends without it, the job says so: a staged version is public only once a maintainer approves it on npmjs.com
     (the account's Staged Packages, Approve; or `npm stage approve <stage-id>`, with 2FA). Then **Re-run failed
     jobs**: the version is on npm with this tarball, and nothing is published twice. npm's `latest` is what tells
     every npm install that there is an update (src/registry.ts), so it goes last of what CI publishes.

The job installs nothing (no `npm ci`, no cache): scripts/publish.ts uses Node's own modules only, so no dependency
runs next to the publish token. It alone has `contents: write` (the Release) and `id-token: write` (npm's OIDC
token); the rest of the workflow reads only. Its Node is the package job's, one version in `.github/node-version`
(24.22.3, which ships npm 11.19.1), so the npm that packs is the npm that publishes.

**A pull request runs the release job's checks first.** The job **release-dry-run** of `package.yml` runs on a pull
request that changes the packaging: the same Node, the same artifact, and `node scripts/publish.ts check --dry-run`.
That is the step `check` without a tag: the version of `package.json`, no check of `main`, and CI's runs of the pull
request's head commit read once, not waited for. It has no environment and no `id-token`, so it can publish nothing.
A tag is never moved, so a release job that breaks on its tag is fixed only by a new version: this is where it
breaks first.

**A re-run publishes nothing twice.** A GitHub Release that is already there with the same tarball (same sha256)
counts as made, and a version npm already has with the same `dist.integrity` counts as published. With another
tarball, either one fails the job and nothing is changed: a published version is never replaced, a fix is a new
version. So a run that failed halfway (npm down, a slow CI) is fixed by **Re-run failed jobs**.

**When the release job stopped before publishing** (`wait-ci` gave up or found a failed run; the log ends with
"Nothing was published."): wait until CI's full run of the tag (`ci.yml`, event push) has passed, re-running that
run first if it failed. Then open the `package.yml` run of the tag and choose **Re-run failed jobs** once. The job
asks CI again and goes on to the Release and npm. Nothing is published twice: the steps after `wait-ci` had not
run, and any that had counts as done (see above).

**The window before the tap.** Between step 4 of the job and step 6 above, npm has the new version while the tap
still has the old formula. A Homebrew install reads the tap's formula, not npm's `latest`, so it offers the version
only once the tap's pull request is merged, and its Update runs `brew update` before `brew upgrade`, so brew sees
that formula at once ([updates.md](updates.md#homebrew-and-npm-installs)).

## How npm trusts it

npm's trusted publishing (OIDC, [docs.npmjs.com/trusted-publishers](https://docs.npmjs.com/trusted-publishers)):
no npm token is stored on GitHub, and no one types an OTP. The package's settings on npmjs.com name the publisher:
GitHub Actions, the repository `foxpixelhq/bulbboard`, the workflow `package.yml` and the environment `npm`. npm
checks them against the run's identity token; `repository.url` in `package.json` must be this repository. Two
things follow from npm's rules:

- npm checks the name of the workflow the run started from. A workflow called by another one (`workflow_call`)
  carries the caller's name, so the publishing job lives in `package.yml` and the tag starts `package.yml` itself.
- A new trusted publisher must publish once within 2 days, or it expires and has to be made again on npmjs.com.

## What GitHub enforces

Two settings of the repository, both made with `gh api` by its admin, and both read by the step `check` of the release
job (and of release-dry-run) before anything is published (`checkEnvironment` in scripts/publish.ts). A deleted
environment would not stop a run on its own: a job that names a missing environment gets a new one without rules.

- **The environment `npm`**: the release job runs in it, and its deployment policy lets only `v*` tags deploy, so
  no branch, pull request or run by hand gets npm's trust. No required reviewers: the pushed tag is the decision.
- **The ruleset "release tags"**: only the repository's admins create, move or delete a `v*` tag.

To make them again (on a new repository, or after one was deleted):

```sh
gh api --method PUT repos/foxpixelhq/bulbboard/environments/npm \
  -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
gh api --method POST repos/foxpixelhq/bulbboard/environments/npm/deployment-branch-policies -f name='v*' -f type=tag
gh api --method POST repos/foxpixelhq/bulbboard/rulesets --input - <<'EOF'
{"name": "release tags", "target": "tag", "enforcement": "active",
 "conditions": {"ref_name": {"include": ["refs/tags/v*"], "exclude": []}},
 "rules": [{"type": "creation"}, {"type": "update"}, {"type": "deletion"}],
 "bypass_actors": [{"actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "always"}]}
EOF
```

`actor_id` 5 is the repository role admin. To check them by hand (the release job reads the same, except the bypass
list, which GitHub shows only to whoever can edit the ruleset):

```sh
gh api repos/foxpixelhq/bulbboard/environments/npm --jq '{deployment_branch_policy, rules: [.protection_rules[].type]}'
gh api repos/foxpixelhq/bulbboard/environments/npm/deployment-branch-policies --jq '.branch_policies[] | {name, type}'
gh api repos/foxpixelhq/bulbboard/rulesets --jq '.[] | select(.name == "release tags") | .id'
gh api repos/foxpixelhq/bulbboard/rulesets/<that id> --jq '{target, enforcement, conditions, rules, bypass_actors}'
```

The environment shows `custom_branch_policies: true` with the one policy `{"name": "v*", "type": "tag"}` and only
the rule `branch_policy` (no `required_reviewers`, no `wait_timer`).

## Why the tags v1.0.1 and v1.0.2 built no package

Until 1.0.2, `ci.yml` called `package.yml` for a tag as its last job, with `needs: gate` and the `if:`
`startsWith(github.ref, 'refs/tags/v')`. An `if:` without a status function counts as `success() && …`, and GitHub
skips such a job when any job before it in the chain was skipped, not only the one it names. On a tag the pull
request jobs of `ci.yml` (`select`, `visual-pr`, `pages-diff`) are always skipped; the gate ran anyway (its own
`if:` has `!cancelled()`) and passed, and the package job was skipped after it (the run of v1.0.1, 2026-12-01:
`CI gate` success, `package` skipped). Both tags were then packaged by a run by hand of `package.yml`.

Now the tag starts `package.yml` by its own `push: tags: ['v*']`, the same trigger that starts `ci.yml` on every
tag, and the release job waits for CI's full run itself instead of being called after it.
