import { createHash } from 'node:crypto';
import { lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { PARK_FINDING } from './brand.ts';

/**
 * Where an agent or skill comes from, and whether the page may delete it. Decided from where its file
 * is on disk (after links), never from what the file says: a definition's text is untrusted and could
 * claim anything. src/agentRemoval.ts asks the same rules again before it moves anything.
 */

/** The origin a tile names: Bulbboard's, a review role's (Bulbboard's own or yours), Claude Code's own, a plugin's, yours, or not known. */
export type OriginGroup = 'bulbboard' | 'review-role' | 'claude-code' | 'web' | 'yours' | 'unknown';

export interface PluginInfo {
  /** The plugin's name, as its agents and skills are prefixed. */
  name: string;
  /** "<name>@<marketplace>", as Claude Code's plugin commands take it. */
  key: string;
  marketplace: string | null;
  /** Where the marketplace comes from: a repo's URL, a URL, or a folder; null when not known. */
  source: string | null;
  /** The install's scope (user, project, local); null when not known. */
  scope: string | null;
}

/** Whether a source may be deleted from the page, and what would move; or why not. */
export type Removal =
  | { allowed: true; target: string; what: 'file' | 'folder'; note: string | null; /** A slash command (a .md file under .claude/commands): the page and the archive name it so. */ command?: boolean }
  | { allowed: false; reason: string; commands: string[] };

/**
 * What a definition that Bulbboard itself ships can be told on the page: whether sessions see it, and
 * whether it may be turned off. A skill of the package can (its copy in ~/.claude/skills moves into the
 * archive, and the setting turnedOffSkills makes setup, updates and Health leave it out); a review role
 * cannot, because reviews read roles from the package by id.
 */
export interface BuiltIn {
  state: 'on' | 'off';
  turnOff: { allowed: true; target: string; note: string | null } | { allowed: false; reason: string };
}

/** One definition of an agent or skill: one file, or a built-in agent. */
export interface Source {
  /** Stable from one read to the next; the only thing the page sends to delete it. */
  id: string;
  group: OriginGroup;
  /** A few words the page builds its chip from: "user", "project app", "plugin qa", "built in", "built in, turned off", "review role". */
  label: string;
  /** Why the group is unknown; null otherwise. */
  why: string | null;
  /** The definition file, with ~ for the home folder; null for a built-in agent. */
  file: string | null;
  /** Where the file or folder really is when it is a link, with ~; null when it is no link. */
  linkTo: string | null;
  plugin: PluginInfo | null;
  removal: Removal;
  /** Bulbboard's own skills and review roles: whether they are on, and whether they may be turned off; null for any other. */
  builtin: BuiltIn | null;
}

/** What discovery knows of a definition: what it is, which file, and the folder it was found in. */
export interface Found {
  kind: 'agents' | 'skills';
  name: string;
  type: 'built-in' | 'user' | 'plugin' | 'project' | 'review-role';
  /** The project's repo name, for a project definition. */
  repo?: string;
  plugin?: PluginInfo;
  /** The definition file, absolute; null for a built-in agent. */
  file: string | null;
  /** A skill of Bulbboard's package that was turned off: `file` is the package's SKILL.md, nothing is in ~/.claude/skills. */
  off?: boolean;
}

/** A plugin install, from ~/.claude/plugins/installed_plugins.json, switched on or not. */
export interface PluginInstall {
  info: PluginInfo;
  installPath: string;
}

export interface Place {
  home: string;
  repos: Array<{ path: string; name: string }>;
  /** The Bulbboard clone; null when not known (tests of other things). */
  projectRoot: string | null;
  plugins: PluginInstall[];
  /** The names of the skills in Bulbboard's package (src/builtinSkills.ts): the ones in ~/.claude/skills with these names are Bulbboard's. */
  builtinSkills?: string[];
}

/** What a placed source keeps for src/agentRemoval.ts: the absolute paths behind it. */
export interface Placed {
  source: Source;
  /** The file (an agent, a command) or folder (a skill) a delete would move; null for none. */
  entry: string | null;
}

/** Where setup copies a skill of the package: a folder of ~/.claude/skills, with the skill's name. */
export const setupSkillDir = (home: string, name: string) => path.join(home, '.claude', 'skills', name);

/** Why a review role cannot be turned off. */
export const ROLE_NO_TURN_OFF =
  'Review roles are read from Bulbboard’s package by every review, and presets and the review protocol name them by id: a role left out would quietly shrink the panel a preset promises. To change one, put a role with the same id in your reviewers folder: it replaces the built-in one.';

/** The folders a delete may move something out of: each holds agents, skills or slash commands directly. */
export function deletableFolders(place: Pick<Place, 'home' | 'repos'>): string[] {
  const bases = [place.home, ...place.repos.map((r) => r.path)];
  return bases.flatMap((base) => [path.join(base, '.claude', 'agents'), path.join(base, '.claude', 'skills'), path.join(base, '.claude', 'commands')]);
}

/** The commands folder of the home folder and of every scanned repo: slash commands may lie in it or in folders below it. */
const commandRoots = (place: Pick<Place, 'home' | 'repos'>) => [place.home, ...place.repos.map((r) => r.path)].map((base) => path.join(base, '.claude', 'commands'));

/** The commands folder a file lies in or below (at any depth), or null. */
function commandRootOf(entry: string, place: Pick<Place, 'home' | 'repos'>): string | null {
  return commandRoots(place).find((root) => entry.startsWith(`${root}${path.sep}`)) ?? null;
}

/** The slash command's name, as a session types it: /<folder>:<name> for one in a subfolder. */
const commandName = (entry: string, root: string) => path.relative(root, entry).replace(/\.md$/, '').split(path.sep).join(':');

/** The folders below `root` down to `parent`, in order, `parent` included; none when `parent` is `root`. */
function subfoldersBetween(root: string, parent: string): string[] {
  const parts = path.relative(root, parent).split(path.sep).filter(Boolean);
  return parts.map((_, i) => path.join(root, ...parts.slice(0, i + 1)));
}

export const NO_DEFINITION_WHY = 'No definition file was found on this Mac for this name. It may be built into Claude Code, or it was removed.';

const under = (p: string, base: string) => p === base || p.startsWith(`${base}${path.sep}`);
const tilde = (file: string, home: string) => (file.startsWith(`${home}/`) ? `~/${file.slice(home.length + 1)}` : file);
const real = (p: string) => realpath(p).catch(() => null);
const isLink = (p: string) =>
  lstat(p).then(
    (s) => s.isSymbolicLink(),
    () => false,
  );

/**
 * A plugin key a shown command can take as it is: word characters, `.` and `-` around one `@`, so no
 * spaces, quotes or anything else a shell reads. The page shows the command to be pasted in a terminal.
 */
const SAFE_KEY = /^[\w.-]+@[\w.-]+$/;
/** The scopes Claude Code installs a plugin in: only these go into a shown command, never other text from the file. */
const SCOPES = new Set(['user', 'project', 'local']);

export function sourceId(found: Pick<Found, 'kind' | 'type' | 'file' | 'name'>): string {
  return createHash('sha256').update(`${found.kind}\0${found.type}\0${found.file ?? found.name}`).digest('hex').slice(0, 16);
}

/** The file or folder that stands for a definition: the folder of a SKILL.md, the file otherwise. */
export function entryOf(found: Pick<Found, 'kind' | 'file'>): string | null {
  if (!found.file) return null;
  return found.kind === 'skills' && path.basename(found.file) === 'SKILL.md' ? path.dirname(found.file) : found.file;
}

/** Real paths of the places sources are compared with, read once per discovery. */
export async function realPlaces(place: Place): Promise<{ root: string | null; plugins: string; installs: Array<{ real: string; info: PluginInfo }> }> {
  const pluginsDir = path.join(place.home, '.claude', 'plugins');
  const installs = [];
  for (const install of place.plugins) installs.push({ real: (await real(install.installPath)) ?? install.installPath, info: install.info });
  return {
    root: place.projectRoot ? ((await real(place.projectRoot)) ?? place.projectRoot) : null,
    plugins: (await real(pluginsDir)) ?? pluginsDir,
    installs,
  };
}

/** Where a definition comes from and whether it may be deleted, from the disk as it is now. */
export async function placeSource(found: Found, place: Place, reals: Awaited<ReturnType<typeof realPlaces>>): Promise<Placed> {
  const id = sourceId(found);
  const { home } = place;
  const entry = entryOf(found);
  const base = { id, file: found.file ? tilde(found.file, home) : null, linkTo: null as string | null, plugin: found.plugin ?? null, why: null as string | null, builtin: null as BuiltIn | null };
  const refuse = (reason: string, commands: string[] = []): Removal => ({ allowed: false, reason, commands });

  // A skill of the package that was turned off: it lies in the package, not in ~/.claude/skills.
  if (found.off) {
    const reason = 'It is turned off: sessions do not see it. Turn it on to copy it into ~/.claude/skills again.';
    const builtin: BuiltIn = { state: 'off', turnOff: { allowed: false, reason: 'It is turned off already.' } };
    return { entry, source: { ...base, builtin, group: 'bulbboard', label: 'built in, turned off', removal: refuse(reason) } };
  }

  if (!entry) {
    if (found.type === 'built-in') return { entry, source: { ...base, group: 'claude-code', label: 'built in', removal: refuse('Built into Claude Code; it cannot be deleted.') } };
    const why = 'Bulbboard was given no file for it.';
    return { entry, source: { ...base, group: 'unknown', label: 'unknown', why, removal: refuse(why) } };
  }

  const where = await real(entry);
  if (where === null) {
    const why = `Its file ${tilde(entry, home)} could not be read just now.`;
    return { entry, source: { ...base, group: 'unknown', label: 'unknown', why, removal: refuse(why) } };
  }
  const linked = await isLink(entry);
  const linkTo = linked ? tilde(where, home) : null;
  const shown = { ...base, linkTo };
  const linkReason = `${tilde(entry, home)} is a link to ${linkTo}. Bulbboard does not delete links that point elsewhere; remove it yourself if you mean to.`;

  // 1. In Bulbboard's own clone: a review role, or a link into it.
  if (reals.root && under(where, reals.root)) {
    const role = found.type === 'review-role';
    const reason = `This is part of Bulbboard itself (${tilde(place.projectRoot ?? reals.root, home)}): deleting it would change Bulbboard's own files, and an update would put it back.`;
    const builtin: BuiltIn | null = role ? { state: 'on', turnOff: { allowed: false, reason: ROLE_NO_TURN_OFF } } : null;
    return { entry, source: { ...shown, builtin, group: role ? 'review-role' : 'bulbboard', label: role ? 'review role' : 'part of Bulbboard', removal: refuse(linked ? linkReason : reason) } };
  }

  // 2. A skill of Bulbboard's package, where setup copies it (a folder of ~/.claude/skills named like the package's).
  if (found.kind === 'skills' && found.type === 'user' && !linked && place.builtinSkills?.some((name) => entry === setupSkillDir(home, name))) {
    const notes = [
      'Turning it off moves its folder into the archive. Setup, updates and Health then leave it out, and you can turn it on again here.',
      path.basename(entry) === PARK_FINDING ? '~/.claude/CLAUDE.md still has the line that asks every session to use it; Bulbboard does not edit that file, and setup will not add the line again while it is off.' : null,
    ].filter((n) => n !== null);
    const turn = await allowedOrNot(entry, 'folder', place, notes.join(' '));
    const turnOff: BuiltIn['turnOff'] = turn.allowed ? { allowed: true, target: turn.target, note: turn.note } : { allowed: false, reason: turn.reason };
    const removal = refuse('Built in: Bulbboard’s setup installs it, so deleting it would only have setup copy it back. Turn it off instead.');
    return { entry, source: { ...shown, builtin: { state: 'on', turnOff }, group: 'bulbboard', label: 'built in', removal } };
  }

  // 3. In a plugin's folder (also through a link): that plugin's.
  const install = reals.installs.filter((i) => under(where, i.real)).sort((a, b) => b.real.length - a.real.length)[0];
  if (found.type === 'plugin' || install || under(where, reals.plugins)) {
    const plugin = found.plugin ?? install?.info ?? null;
    const label = plugin ? `plugin ${plugin.name}` : 'a plugin folder';
    if (linked) return { entry, source: { ...shown, plugin, group: 'web', label, removal: refuse(linkReason) } };
    if (!plugin) return { entry, source: { ...shown, plugin, group: 'web', label, removal: refuse('It lies in Claude Code’s plugin folder, in no plugin Bulbboard can name. Use /plugin in a session to see which plugin it belongs to.') } };
    const known = plugin.scope === null || SCOPES.has(plugin.scope);
    const scope = known && plugin.scope && plugin.scope !== 'user' ? ` --scope ${plugin.scope}` : '';
    const commands = SAFE_KEY.test(plugin.key) && known ? [`claude plugin disable ${plugin.key}${scope}`, `claude plugin uninstall ${plugin.key}${scope}`] : [];
    const where2 = scope ? ' in the repo it is installed for' : '';
    const reason = `Part of plugin ${plugin.name}. It goes only with the whole plugin: disable the plugin (it can be enabled again) or uninstall it with Claude Code’s own command, in a terminal${where2}. Sessions that run keep it until /reload-plugins.${commands.length ? '' : ' Use /plugin in a session: the plugin’s name or scope is not one Bulbboard puts in a command.'}`;
    return { entry, source: { ...shown, plugin, group: 'web', label, removal: refuse(reason, commands) } };
  }

  // 4. Your own files: user, project, your review roles.
  if (found.type === 'user' || found.type === 'project' || found.type === 'review-role') {
    const label = found.type === 'user' ? 'user' : found.type === 'project' ? `project ${found.repo ?? ''}`.trim() : 'your review role';
    if (found.type === 'review-role') {
      return { entry, source: { ...shown, group: 'review-role', label, removal: refuse(`Your own review role. Review roles are not deleted from here: remove ${tilde(entry, home)} to remove it.`) } };
    }
    if (linked) return { entry, source: { ...shown, group: 'yours', label, removal: refuse(linkReason) } };
    // A skill is a folder (its SKILL.md is inside); an agent and a slash command (.claude/commands/<name>.md) are one file.
    const what = entry === found.file ? 'file' : 'folder';
    const commandRoot = found.kind === 'skills' && what === 'file' ? commandRootOf(entry, place) : null;
    const notes = [
      commandRoot ? `This is the slash command /${commandName(entry, commandRoot)}: sessions will no longer have it.` : null,
      // A file in a repo may be one git tracks: the move leaves that repo a deleted file, which is no reason to refuse.
      found.type === 'project' ? `It lies in the repo ${found.repo ?? 'it belongs to'}. If git tracks it there, the move shows up as a deleted file in that repo; Undo puts it back, or git restore does.` : null,
    ].filter((n) => n !== null);
    const note = notes.length ? notes.join(' ') : null;
    return { entry, source: { ...shown, group: 'yours', label, removal: await allowedOrNot(entry, what, place, note, commandRoot !== null) } };
  }

  const why = `Its file is at ${tilde(where, home)}, in none of the places Bulbboard knows.`;
  return { entry, source: { ...shown, group: 'unknown', label: 'unknown', why, removal: refuse(why) } };
}

/** Allowed, with what moves, unless the disk says otherwise (diskProblem). */
async function allowedOrNot(entry: string, what: 'file' | 'folder', place: Pick<Place, 'home' | 'repos'>, note: string | null, command = false): Promise<Removal> {
  const problem = await diskProblem(entry, what, place);
  if (problem) return { allowed: false, reason: problem, commands: [] };
  return command ? { allowed: true, target: tilde(entry, place.home), what, note, command } : { allowed: true, target: tilde(entry, place.home), what, note };
}

/**
 * The checks only the disk can answer, made again right before a move: the entry, its folder and that
 * folder's .claude are no links, and the entry is a file (an agent) or a folder (a skill). Null when
 * all is well, else the reason.
 */
export async function diskProblem(entry: string, what: 'file' | 'folder', place: Pick<Place, 'home' | 'repos'>): Promise<string | null> {
  const parent = path.dirname(entry);
  // A slash command may lie in a subfolder of a commands folder (/folder:name); nothing else lies deeper.
  const root = what === 'file' ? commandRootOf(entry, place) : null;
  if (!deletableFolders(place).includes(parent) && !root) return 'It is outside the agents, skills and commands folders Bulbboard deletes from.';
  const home = place.home;
  // .claude, then each folder down to the entry's own: every one a real folder, none a link.
  const folders = [path.dirname(root ?? parent), ...(root ? [root, ...subfoldersBetween(root, parent)] : [parent])];
  for (const folder of folders) {
    try {
      const stats = await lstat(folder);
      if (stats.isSymbolicLink()) return `${tilde(folder, home)} is a link to somewhere else; Bulbboard does not delete through links.`;
      if (!stats.isDirectory()) return `${tilde(folder, home)} is no folder.`;
    } catch {
      return `${tilde(folder, home)} is gone.`;
    }
  }
  try {
    const stats = await lstat(entry);
    if (stats.isSymbolicLink()) return `${tilde(entry, home)} is a link to somewhere else; Bulbboard does not delete links.`;
    if (what === 'file' ? !stats.isFile() : !stats.isDirectory()) return `${tilde(entry, home)} is no longer a ${what}.`;
  } catch {
    return `${tilde(entry, home)} is gone already.`;
  }
  return null;
}
