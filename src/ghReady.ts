// Whether the GitHub CLI is ready for `bulbboard push-branch` (src/pushBranch.ts): installed, and holding a login
// for github.com. One check, said the same in three places: Settings when the person turns Push and open pull
// requests without asking on, Health while it is on, and push-branch itself before any push.
//
// It runs `gh auth token --hostname github.com`, which reads gh's own stored login and asks no server: Bulbboard
// sends nothing anywhere for it (only the optional update check leaves the machine). Its output is the token; it
// is dropped unread, never printed, kept or logged. So the check knows gh has a login, not that GitHub still takes
// it: a login GitHub revoked fails at push-branch's first gh call instead, with gh's own words.
import type { HealthTile } from './healthTile.ts';
import type { Runner } from './run.ts';

/** How long gh may take to answer; it reads a file or the keychain. */
const GH_TIMEOUT_MS = 20_000;

/** The fix when gh is missing or holds no login for github.com, as Settings, Health and push-branch say it. */
export const GH_INSTALL = 'Install the GitHub CLI (brew install gh, or https://cli.github.com), then run gh auth login --hostname github.com in a terminal.';
export const GH_LOGIN = 'Run gh auth login --hostname github.com in a terminal.';

/** Why gh is not ready for push-branch, with the fix; null when it is installed and holds a login for github.com. */
export async function ghAdvice(run: Runner): Promise<string | null> {
  const r = await run('gh', ['auth', 'token', '--hostname', 'github.com'], { timeoutMs: GH_TIMEOUT_MS, env: { GH_PROMPT_DISABLED: '1' } });
  if (r.code === 0) return null;
  if (r.spawnError !== null) return `The GitHub CLI (gh) is not installed or not on Bulbboard's PATH. ${GH_INSTALL}`;
  if (r.timedOut) return `gh did not answer in ${GH_TIMEOUT_MS / 1000} s when asked for its github.com login. ${GH_LOGIN}`;
  return `The GitHub CLI (gh) is not logged in to github.com. ${GH_LOGIN}`;
}

/** Health's tile while Push and open pull requests without asking is on and gh is not ready; null otherwise. */
export function ghTile(advice: string | null): HealthTile | null {
  if (advice === null) return null;
  return { tone: 'warn', title: 'GitHub CLI not ready for push-branch', cause: 'Workers cannot push or open pull requests without asking.', fix: advice };
}
