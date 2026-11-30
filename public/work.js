// @ts-check
// What a session runs besides its own turn, on the page: its subagents and background shells (src/sessionWork.ts
// reads them; the server puts them on the session as `work`). Three places show it:
//   - under a session's name (and under a repo's session chips), two small lamp lines: "worktree 2" and
//     "agents 2 · 1 shell". A line is left out when its count is 0; the tooltip names each subagent and shell;
//   - in a repo's body, under each session of its one list: its subagents and shells, one clipped line each
//     (runLines), in full in the row's detail (runDetail). folderOf names the folder the list is grouped by;
//   - in the Now strip, the total next to "working".
// Every word of a subagent's description and of a shell's command was written by an agent: it goes in as text.

import { h, lamp, plural } from './dom.js';

/** @import { SessionView } from '../src/state.ts' */
/** @import { WorkAgent } from '../src/parsers/work.ts' */

/** @param {SessionView} s */
const agentsOf = (s) => (s.live ? (s.work?.agents ?? []) : []);
/** @param {SessionView} s */
const shellsOf = (s) => (s.live ? (s.work?.shells ?? []) : []);

/**
 * "28m 40s", "1h 05m": how long something has run.
 * @param {number} ms
 */
export function duration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/**
 * "364.6k", "1.2M", "950".
 * @param {number} n
 */
export function tokenCount(n) {
  // 999 950 and up would print as "1000.0k".
  if (n >= 999_950) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

/**
 * "2 agents · 1 shell", "" when none run.
 * @param {number} agents
 * @param {number} shells
 */
export function workWords(agents, shells) {
  return [agents > 0 ? plural(agents, 'agent') : null, shells > 0 ? plural(shells, 'shell') : null].filter(Boolean).join(' · ');
}

/**
 * The subagents and shells of these sessions, added up.
 * @param {SessionView[]} sessions
 */
export function workTotals(sessions) {
  return { agents: sessions.reduce((n, s) => n + agentsOf(s).length, 0), shells: sessions.reduce((n, s) => n + shellsOf(s).length, 0) };
}

/**
 * The folders the live sessions work in that are below the repo's own: its worktrees.
 * @param {SessionView[]} sessions
 * @param {string} repoPath
 */
export function worktreeFolders(sessions, repoPath) {
  const below = sessions.filter((s) => s.live && !s.inParentFolder && s.cwd.startsWith(`${repoPath}/`)).map((s) => s.cwd);
  return [...new Set(below)];
}

/**
 * One line per subagent and shell, as text (the tooltip of the lines, and the lines in the body).
 * @param {SessionView[]} sessions
 * @param {number} now
 */
export function workTooltip(sessions, now = Date.now()) {
  return sessions.flatMap((s) => [...agentsOf(s).map((a) => agentText(a, now)), ...shellsOf(s).map((x) => shellText(x, now))]).join('\n');
}

/**
 * @param {WorkAgent} a
 * @param {number} now
 */
function agentText(a, now) {
  return [a.type, a.description, a.startedAt === null ? null : duration(now - a.startedAt), `↓ ${tokenCount(a.tokens)} tokens`].filter(Boolean).join(' · ');
}

/**
 * @param {{ command: string, startedAt: number | null }} x
 * @param {number} now
 */
function shellText(x, now) {
  return [x.command, x.startedAt === null ? null : duration(now - x.startedAt)].filter(Boolean).join(' · ');
}

/**
 * The two small lamp lines for these sessions: "worktree N" and "agents N · M shells". The worktree lamp is
 * lit while a session works in one; the agents lamp while a subagent runs (shells alone leave it unlit).
 * Nothing at all where both counts are 0.
 * @param {SessionView[]} sessions
 * @param {string} repoPath
 * @param {number} [now]
 */
export function workLines(sessions, repoPath, now = Date.now()) {
  const trees = worktreeFolders(sessions, repoPath);
  const { agents, shells } = workTotals(sessions);
  if (trees.length === 0 && agents === 0 && shells === 0) return null;
  const treeBusy = sessions.some((s) => s.live && trees.includes(s.cwd) && s.activity === 'busy');
  return h(
    'span',
    { class: 'work-lines' },
    trees.length > 0
      ? h('small', { class: 'work-line', dataset: { kind: 'worktree' }, title: trees.map((t) => t.slice(repoPath.length + 1)).join('\n') }, lamp(treeBusy ? 'busy' : 'quiet', 'small'), 'worktree ', h('span', { class: 'work-n' }, String(trees.length)))
      : null,
    agentsLine(sessions, now),
  );
}

/**
 * "agents 2 · 1 shell" with its lamp: lit while a subagent runs, unlit when only shells do. Null when none run;
 * its tooltip names each one.
 * @param {SessionView[]} sessions
 * @param {number} [now]
 */
export function agentsLine(sessions, now = Date.now()) {
  const { agents, shells } = workTotals(sessions);
  if (agents === 0 && shells === 0) return null;
  return h(
    'small',
    { class: 'work-line', dataset: { kind: 'agents' }, title: workTooltip(sessions, now) },
    lamp(agents > 0 ? 'busy' : 'quiet', 'small'),
    agents > 0 ? ['agents ', h('span', { class: 'work-n' }, String(agents))] : null,
    agents > 0 && shells > 0 ? ' · ' : null,
    shells > 0 ? plural(shells, 'shell') : null,
  );
}

/**
 * What a session runs, one line each, for its row: a subagent (its type and description) and a shell (its
 * command) are cut at the row's edge instead of wrapping; the whole text is in the row's detail
 * (runDetail), which a keyboard and a finger can open. Null when it runs none.
 * @param {SessionView} s
 * @param {number} [now]
 */
export function runLines(s, now = Date.now()) {
  const agents = agentsOf(s);
  const shells = shellsOf(s);
  if (agents.length === 0 && shells.length === 0) return null;
  return h(
    'ul',
    { class: 'work-runs' },
    agents.map((a) =>
      h(
        'li',
        { dataset: { kind: 'agent' } },
        lamp('busy', 'small'),
        // The spaces are not drawn (the row is a flex box) but separate the words for a screen reader and for a copy.
        ' ',
        h('code', { class: 'work-type' }, a.type),
        ' ',
        a.description ? [h('span', { class: 'work-desc', title: a.description }, a.description), ' '] : null,
        a.startedAt === null ? null : h('span', { class: 'work-time' }, duration(now - a.startedAt)),
      ),
    ),
    shells.map((x) =>
      h('li', { dataset: { kind: 'shell' } }, lamp('quiet', 'small'), ' ', h('code', { class: 'work-command', title: x.command }, x.command), x.startedAt !== null ? [' ', h('span', { class: 'work-time' }, duration(now - x.startedAt))] : null),
    ),
  );
}

/**
 * The same subagents and shells in full, as the term and description pairs of a session's detail list:
 * the whole command, wrapped, and a subagent's tokens. Empty when it runs none.
 * @param {SessionView} s
 * @param {number} [now]
 */
export function runDetail(s, now = Date.now()) {
  return [
    ...agentsOf(s).flatMap((a) => [
      h('dt', {}, 'Agent'),
      h(
        'dd',
        { dataset: { kind: 'agent' } },
        h('code', {}, a.type),
        a.description ? [' ', a.description] : null,
        a.startedAt === null ? null : ` · ${duration(now - a.startedAt)}`,
        ` · ↓ ${tokenCount(a.tokens)} tokens`,
      ),
    ]),
    ...shellsOf(s).flatMap((x) => [
      h('dt', {}, 'Shell'),
      h('dd', { dataset: { kind: 'shell' } }, h('code', { class: 'work-command' }, x.command), x.startedAt === null ? null : ` · ${duration(now - x.startedAt)}`),
    ]),
  ];
}

/** Where Claude Code puts the worktrees it makes inside a repo; a folder there is named without it. */
const WORKTREES = '.claude/worktrees/';

/**
 * How the page names the folder a session works in, in one place: "Repo folder" for the repo's own, the
 * name of the worktree (its path below .claude/worktrees/, or below the repo) for one inside it, "Parent
 * folder" for a session started above the repo, and the path itself for any other. `kind` is what
 * data-folder says: "repo", or "worktree" for every other folder.
 * @param {SessionView} s
 * @param {string} repoPath
 * @param {(path: string) => string} [short] how a path outside the repo is written (~ for the home folder)
 * @returns {{ kind: 'repo' | 'worktree', name: string, path: string }}
 */
export function folderOf(s, repoPath, short = (p) => p) {
  if (s.cwd === repoPath) return { kind: 'repo', name: 'Repo folder', path: s.cwd };
  if (s.inParentFolder) return { kind: 'worktree', name: 'Parent folder', path: s.cwd };
  if (s.cwd.startsWith(`${repoPath}/`)) {
    const below = s.cwd.slice(repoPath.length + 1);
    return { kind: 'worktree', name: below.startsWith(WORKTREES) ? below.slice(WORKTREES.length) : below, path: s.cwd };
  }
  return { kind: 'worktree', name: short(s.cwd), path: s.cwd };
}

/**
 * The branch of a worktree, only where it says something the folder's name does not: Claude Code names
 * the branch of a worktree "worktree-<name>", so that and the name itself are not shown again. The repo's
 * own folder is on the branch its row shows.
 * @param {SessionView} s
 * @param {{ kind: string, name: string }} folder
 * @returns {string | null}
 */
export function folderBranch(s, folder) {
  const branch = s.branch ?? null;
  if (folder.kind === 'repo' || !branch) return null;
  return branch === folder.name || branch === `worktree-${folder.name}` ? null : branch;
}

/**
 * Sessions grouped by the folder they work in: the repo's own first, then the others by name.
 * @param {SessionView[]} sessions
 * @param {string} repoPath
 * @param {(path: string) => string} [short]
 */
export function groupByFolder(sessions, repoPath, short) {
  /** @type {Map<string, { folder: ReturnType<typeof folderOf>, sessions: SessionView[] }>} */
  const groups = new Map();
  for (const s of sessions) {
    const at = groups.get(s.cwd) ?? { folder: folderOf(s, repoPath, short), sessions: [] };
    at.sessions.push(s);
    groups.set(s.cwd, at);
  }
  return [...groups.values()]
    .sort((a, b) => (a.folder.kind === 'repo' ? -1 : b.folder.kind === 'repo' ? 1 : a.folder.name.localeCompare(b.folder.name)))
    .map((g) => ({ ...g, branch: g.sessions.map((s) => folderBranch(s, g.folder)).find(Boolean) ?? null }));
}

