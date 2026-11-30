import { ParseError } from './errors.ts';

const COMMAND = 'git status --porcelain=v2 --branch';

export interface GitStatus {
  /** null when HEAD is detached. */
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  /** Tracked files with staged, unstaged or conflicting changes. */
  changed: number;
  untracked: number;
}

export function parseGitStatusV2(stdout: string): GitStatus {
  const status: GitStatus = {
    branch: null,
    detached: false,
    upstream: null,
    ahead: null,
    behind: null,
    changed: 0,
    untracked: 0,
  };
  let sawHead = false;

  for (const line of stdout.split('\n')) {
    if (line.startsWith('# branch.head ')) {
      sawHead = true;
      const head = line.slice('# branch.head '.length);
      if (head === '(detached)') status.detached = true;
      else status.branch = head;
    } else if (line.startsWith('# branch.upstream ')) {
      status.upstream = line.slice('# branch.upstream '.length);
    } else if (line.startsWith('# branch.ab ')) {
      const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
      if (ab) {
        status.ahead = Number(ab[1]);
        status.behind = Number(ab[2]);
      }
    } else if (line.startsWith('1 ') || line.startsWith('2 ') || line.startsWith('u ')) {
      status.changed++;
    } else if (line.startsWith('? ')) {
      status.untracked++;
    }
  }

  if (!sawHead) throw new ParseError(COMMAND, 'no "# branch.head" line');
  return status;
}
