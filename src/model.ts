import type { Session } from './parsers/agents.ts';

/**
 * The one repo directly below `cwd`, for a session started in a folder that is no repo itself
 * (~/Documents/ada-labs holding ~/Documents/ada-labs/ada-labs). Null when the folder is a scan root,
 * or holds no repo or more than one directly below it.
 */
export function repoBelow(cwd: string, repoPaths: string[], roots: string[] = []): string | null {
  const dir = trimSlash(cwd);
  if (roots.some((r) => trimSlash(r) === dir)) return null;
  const prefix = dir === '/' ? '/' : `${dir}/`;
  const below = repoPaths.map(trimSlash).filter((p) => p.length > prefix.length && p.startsWith(prefix) && !p.slice(prefix.length).includes('/'));
  const unique = [...new Set(below)];
  return unique.length === 1 ? unique[0]! : null;
}

/** Whether a folder is `dir` or inside it. */
export function isInside(cwd: string, dir: string): boolean {
  const d = trimSlash(dir);
  const c = trimSlash(cwd);
  return c === d || c.startsWith(`${d}/`);
}

/**
 * Places each session on the deepest repo that contains its cwd; failing that, on the one repo
 * directly below its folder (`viaParent` lists those). Sessions outside every known repo are
 * returned separately so they stay visible.
 */
export function assignSessions<S extends Session>(
  repoPaths: string[],
  sessions: S[],
  roots: string[] = [],
): { byRepo: Map<string, S[]>; outside: S[]; viaParent: Set<S> } {
  const byRepo = new Map<string, S[]>();
  const outside: S[] = [];
  const viaParent = new Set<S>();
  const sorted = [...repoPaths].map(trimSlash).sort((a, b) => b.length - a.length);

  for (const session of sessions) {
    const cwd = trimSlash(session.cwd);
    let repo = sorted.find((p) => cwd === p || cwd.startsWith(`${p}/`));
    if (repo === undefined) {
      const below = repoBelow(cwd, sorted, roots);
      if (below === null) {
        outside.push(session);
        continue;
      }
      repo = below;
      viaParent.add(session);
    }
    const list = byRepo.get(repo) ?? [];
    list.push(session);
    byRepo.set(repo, list);
  }
  return { byRepo, outside, viaParent };
}

/** git@github.com:Org/Repo.git, https://github.com/org/repo and ssh://git@github.com/Org/Repo all become github.com/org/repo. */
export function normaliseOrigin(url: string): string {
  let rest = url.trim();
  const scp = /^[^@/]+@([^:/]+):(.+)$/.exec(rest);
  if (scp) rest = `${scp[1]}/${scp[2]}`;
  else rest = rest.replace(/^[a-z+]+:\/\//i, '').replace(/^[^@/]+@/, '');
  return rest.replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
}

/** For every repo, the other local clones that push to the same origin. */
export function sameOriginClones(repos: Array<{ path: string; origin: string | null }>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const repo of repos) {
    if (!repo.origin) continue;
    const key = normaliseOrigin(repo.origin);
    groups.set(key, [...(groups.get(key) ?? []), repo.path]);
  }
  const result = new Map<string, string[]>();
  for (const paths of groups.values()) {
    if (paths.length < 2) continue;
    for (const p of paths) result.set(p, paths.filter((other) => other !== p));
  }
  return result;
}

function trimSlash(p: string): string {
  return p.length > 1 ? p.replace(/\/+$/, '') : p;
}
