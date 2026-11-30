import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { claudeConfigDir } from './claudeConfig.ts';
import { isRecord } from './parsers/errors.ts';

/**
 * Claude Code mods (plugins with an in-process JS/TS hooks module) and the worker guard. A mod that answers
 * `tool.call` without calling `next` keeps the PreToolUse hooks from settings files from running, those
 * given with --settings included, and a mod's `tool.check` `allow` can approve a call such a hook held
 * and skip an ask rule's prompt, unless managed settings, a managed-mcp.json or a Team or Enterprise login
 * make Claude Code load its built-in guard (docs: permissions, "Precedence among rules, hooks and mods";
 * plugins/mods/events). Bulbboard's worker guard (src/workerSettings.ts) is exactly such hooks and ask
 * rules, so an installed mod can switch it off. Bulbboard does not block mods: it finds them on disk, the
 * places Claude Code loads them from, and the checkup and Health say so (docs/security-model.md, Mods).
 *
 * A folder is a mod when its hooks file (hooks/hooks.json, or the path its manifest's `hooks` names) lists
 * a hooks module under `modules` (the plugin-authoring docs of Claude Code 2.1.331). The mods built into
 * Claude Code (AGENTS.md, diff, easel and others) live inside it, not on disk, so they are not counted.
 */

export interface ModsInputs {
  home: string;
  /** The environment Bulbboard starts sessions with: CLAUDE_CONFIG_DIR and CLAUDE_CODE_PLUGIN_DIRS. */
  env: NodeJS.ProcessEnv;
  /** Where managed settings lie (managedSettingsDir in src/agentView.ts). */
  managedDir: string;
  /** The repos Bulbboard knows: a mod in a repo's .claude/skills loads in every session there. */
  repos?: readonly string[];
}

export interface Mod {
  name: string;
  /** How it gets loaded, with its folder, for example "installed plugin superpowers@official (~/.claude/plugins/…)". */
  where: string;
}

export interface ModsNote {
  mods: Mod[];
  /** The managed files that make Claude Code load its built-in guard; empty when there are none. */
  managed: string[];
  /** What a mod can do to the worker guard, naming the mods. */
  text: string;
  /** What to do about it. */
  advice: string;
}

const readJson = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return null;
  }
};

/** The folders in `dir`, a link to a folder included (stat follows it): a mod may be linked into a skills folder. */
const subfolders = async (dir: string): Promise<string[]> => {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names) {
    const full = path.join(dir, name);
    if (await stat(full).then((s) => s.isDirectory(), () => false)) found.push(full);
  }
  return found;
};

const listsModules = (hooks: unknown): boolean => isRecord(hooks) && Array.isArray(hooks.modules) && hooks.modules.some((m) => typeof m === 'string' && m.trim() !== '');

/** The manifest of the plugin in `dir`: .claude-plugin/plugin.json, else plugin.json; null without one. */
async function manifestOf(dir: string): Promise<Record<string, unknown> | null> {
  for (const file of [path.join(dir, '.claude-plugin', 'plugin.json'), path.join(dir, 'plugin.json')]) {
    const json = await readJson(file);
    if (isRecord(json)) return json;
  }
  return null;
}

/** The plugin name of the mod in `dir`, or null when the folder holds no mod. */
export async function modIn(dir: string): Promise<string | null> {
  const manifest = await manifestOf(dir);
  const name = typeof manifest?.name === 'string' && manifest.name.trim() !== '' ? manifest.name.trim() : path.basename(dir);
  if (listsModules(await readJson(path.join(dir, 'hooks', 'hooks.json')))) return name;
  // A manifest may name its hooks itself: a file (or several) relative to the plugin, or the object inline.
  const hooks = manifest?.hooks;
  if (listsModules(hooks)) return name;
  const files = typeof hooks === 'string' ? [hooks] : Array.isArray(hooks) ? hooks.filter((h): h is string => typeof h === 'string') : [];
  for (const file of files) if (listsModules(await readJson(path.resolve(dir, file)))) return name;
  return null;
}

/** ~ for the home folder, so the page and the checkup show a short path. */
const tildeFor = (home: string) => (p: string) => (p === home ? '~' : p.startsWith(`${home}${path.sep}`) ? `~/${path.relative(home, p).split(path.sep).join('/')}` : p);

/**
 * The folders Claude Code may load a mod from in a session Bulbboard starts, each with how it gets there:
 * installed plugins (installed_plugins.json, less the user-scope ones enabledPlugins turns off), the
 * folders CLAUDE_CODE_PLUGIN_DIRS names (Bulbboard's environment, or the env block of ~/.claude/settings.json),
 * plugins in a skills folder (~/.claude/skills/<name>, a repo's .claude/skills/<name>), and the mods a
 * session wrote (~/.claude/dev-mods/<session>/<name>).
 */
async function candidates({ home, env, repos = [] }: ModsInputs): Promise<Array<{ dir: string; how: string }>> {
  const config = claudeConfigDir(env, home);
  const tilde = tildeFor(home);
  const settings = await readJson(path.join(config, 'settings.json'));
  const enabled = isRecord(settings) && isRecord(settings.enabledPlugins) ? settings.enabledPlugins : {};
  const out: Array<{ dir: string; how: string }> = [];

  const installed = await readJson(path.join(config, 'plugins', 'installed_plugins.json'));
  const plugins = isRecord(installed) ? (isRecord(installed.plugins) ? installed.plugins : installed) : {};
  for (const [key, value] of Object.entries(plugins)) {
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (!isRecord(entry) || typeof entry.installPath !== 'string') continue;
      const scope = typeof entry.scope === 'string' ? entry.scope : 'user';
      if (scope === 'user' && enabled[key] === false) continue;
      const project = typeof entry.projectPath === 'string' ? ` for ${tilde(entry.projectPath)}` : '';
      out.push({ dir: entry.installPath, how: `installed plugin ${key}${project}` });
    }
  }

  const fromSettings = isRecord(settings) && isRecord(settings.env) && typeof settings.env.CLAUDE_CODE_PLUGIN_DIRS === 'string' ? settings.env.CLAUDE_CODE_PLUGIN_DIRS : '';
  for (const list of [env.CLAUDE_CODE_PLUGIN_DIRS ?? '', fromSettings]) {
    for (const raw of list.split(path.delimiter)) {
      const dir = raw.trim().replace(/^~(?=$|\/)/, home);
      if (dir) out.push({ dir, how: 'CLAUDE_CODE_PLUGIN_DIRS' });
    }
  }

  for (const dir of await subfolders(path.join(config, 'skills'))) out.push({ dir, how: 'skills folder' });
  for (const repo of repos) for (const dir of await subfolders(path.join(repo, '.claude', 'skills'))) out.push({ dir, how: `skills folder of ${tilde(repo)}` });
  for (const session of await subfolders(path.join(config, 'dev-mods'))) for (const dir of await subfolders(session)) out.push({ dir, how: 'written by a session' });
  return out;
}

/** The managed files that make Claude Code load its built-in guard. */
async function managedFiles(managedDir: string): Promise<string[]> {
  const found: string[] = [];
  for (const name of ['managed-settings.json', 'managed-mcp.json']) if ((await readJson(path.join(managedDir, name))) !== null) found.push(path.join(managedDir, name));
  const dropIns = await readdir(path.join(managedDir, 'managed-settings.d')).catch(() => [] as string[]);
  for (const name of dropIns.filter((n) => n.endsWith('.json') && !n.startsWith('.')).sort()) found.push(path.join(managedDir, 'managed-settings.d', name));
  return found;
}

/** Shown on Health and in `bulbboard checkup`: why it matters and what to do. */
export const MODS_ADVICE =
  'Bulbboard does not block mods. Keep only mods you trust: turn one off with /plugin in Claude Code or remove its folder; in a terminal, claude plugin validate <folder> lists what a mod hooks. docs/security-model.md, Mods, says more.';

/** The installed mods outside the built-in ones, with the warning; null when there is none. */
export async function readMods(inputs: ModsInputs): Promise<ModsNote | null> {
  const tilde = tildeFor(inputs.home);
  const seen = new Set<string>();
  const mods: Mod[] = [];
  for (const { dir, how } of await candidates(inputs)) {
    const key = path.resolve(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    const name = await modIn(dir);
    if (name !== null) mods.push({ name, where: `${how} (${tilde(dir)})` });
  }
  if (mods.length === 0) return null;
  const managed = await managedFiles(inputs.managedDir);
  const list = mods.map((m) => `${m.name}, ${m.where}`).join('; ');
  const one = mods.length === 1;
  const text =
    `${one ? 'A Claude Code mod is' : `${mods.length} Claude Code mods are`} installed: ${list}. A mod runs inside Claude Code and can keep the worker guard from working: ` +
    'it can answer a tool call before the PreToolUse hooks Bulbboard gives a worker run, and approve a call those hooks or an ask rule would hold, so a worker could push, merge or open a pull request without asking. ' +
    (managed.length
      ? `Managed settings are present (${managed.join(', ')}), so Claude Code loads its built-in guard, which, by its docs, keeps a mod from approving what a hook or rule holds.`
      : 'Only managed settings or a Team or Enterprise login make Claude Code load its built-in guard against that; none is set here (a Team or Enterprise login is not checked).');
  return { mods, managed, text, advice: MODS_ADVICE };
}

/** The lines of `bulbboard checkup` for the mods. */
export function modsLines(note: ModsNote | null | undefined): string[] {
  return note ? [`WARN  Mods: ${note.text}`, `      ${note.advice}`] : [];
}
