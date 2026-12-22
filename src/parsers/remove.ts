import { ParseError } from './errors.ts';

const COMMAND = 'claude rm';

/**
 * What `claude rm <id>` did. It stops a running session and deletes it from `claude agents`. The
 * conversation stays on disk. A worktree the session made is deleted too, but only when nothing in it
 * would be lost; otherwise Claude Code keeps the session and the worktree and says why.
 */
export type RemoveOutcome =
  | { removed: true; worktree: string | null }
  | { removed: false; worktree: string | null; reason: string | null };

// Recorded on Claude Code 2.1.316:
//   removed b7d46edc
//     worktree: “/Users/ada/code/storefront/.claude/worktrees/fix-login”
// and, exit code 1:
//   kept f79205e2 — its worktree is still at “/Users/ada/…/checkout-copy”
//     The worktree has uncommitted changes. Deleting it would lose them.
//     commit or stash them and run 'claude rm f79205e2' again, or delete the session from 'claude agents' (ctrl+x twice) to discard them
// or, for commits on no remote:
//   kept 958e4708 — its worktree is still at “/Users/ada/code/storefront/.claude/worktrees/checkout-totals”
//     1 unpushed commit on “worktree-checkout-totals”: 4ee8e3f “probe”. It exists on no remote, so deleting the worktree would lose it.
//     push it and run 'claude rm 958e4708' again, or discard the worktree and its commits: claude rm 958e4708 --discard-unpushed <commit>@<worktree-id>
const REMOVED = /^removed\s+[0-9a-f]{6,}\b/m;
const KEPT = /^kept\s+[0-9a-f]{6,}\b(.*)$/m;
const WORKTREE = /^\s+worktree:\s*(.+)$/m;

/** A path in “curly” or "straight" quotes, or the bare text. */
function unquote(text: string): string {
  const quoted = /[“"]([^”"]+)[”"]/.exec(text);
  return (quoted ? quoted[1]! : text).trim();
}

export function parseRemove(output: string): RemoveOutcome {
  const kept = KEPT.exec(output);
  if (kept) {
    const lines = output.slice(kept.index).split('\n');
    const where = /[“"][^”"]+[”"]/.exec(kept[1]!)?.[0];
    // The line after "kept" says why, starting with a capital or a count. The lines after it start in lower case and
    // give CLI ways to discard the work, which the page does not offer. The line that counts unpushed commits quotes their
    // subjects, so what they say does not drop it.
    const why = (l: string) => /^\d+ unpushed commits? on /.test(l) || (/^[A-Z0-9]/.test(l) && !/discard/i.test(l));
    const reason = lines.slice(1).map((l) => l.trim()).find(why) ?? null;
    return { removed: false, worktree: where ? unquote(where) : null, reason };
  }
  if (REMOVED.test(output)) {
    const worktree = WORKTREE.exec(output);
    return { removed: true, worktree: worktree ? unquote(worktree[1]!) : null };
  }
  throw new ParseError(COMMAND, 'neither "removed" nor "kept" in the output');
}
