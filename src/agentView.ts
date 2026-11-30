import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';

/**
 * Claude Code turns its background sessions off (`claude agents`, `claude --bg`, `/background`) with the
 * `disableAgentView` setting, allowed in any settings file and enforceable through managed settings, or
 * with the CLAUDE_CODE_DISABLE_AGENT_VIEW variable (docs: settings-reference, env-vars, agent-view).
 * Bulbboard reads and starts sessions only through them, so with them off its list would be empty for
 * no visible reason. This finds out, from the same files Claude Code reads, without running `claude`.
 */

/** The check's name in `bulbboard checkup` and on Health. */
export const AGENT_VIEW_CHECK = 'Background sessions (disableAgentView)';
/** Starts the reason the sessions read gives while they are off; claudeProblem in src/sources/claude.ts knows it. */
export const AGENT_VIEW_OFF = 'Background sessions are turned off in Claude Code: ';

const SETTING = 'disableAgentView';
const VARIABLE = 'CLAUDE_CODE_DISABLE_AGENT_VIEW';

export interface AgentViewInputs {
  home: string;
  /** The environment `claude` runs with: Bulbboard's own. */
  env: NodeJS.ProcessEnv;
  /** Where managed-settings.json and managed-settings.d/ lie (managedSettingsDir). */
  managedDir: string;
}

export interface AgentViewOff {
  /** Where it is turned off, for example "disableAgentView is true in ~/.claude/settings.json". */
  where: string;
  /** Turned off by managed settings: only an administrator can turn it on again. */
  managed: boolean;
}

/** The system folder of Claude Code's managed settings (docs: managed-settings). */
export function managedSettingsDir(platform: string = process.platform): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode';
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode';
  return '/etc/claude-code';
}

/** Claude Code's reading of an on/off variable: 1, true, yes or on turn it on. */
const turnsOn = (value: unknown): boolean => typeof value === 'string' && /^(1|true|yes|on)$/i.test(value.trim());

interface SettingsFile {
  file: string;
  shown: string;
  managed: boolean;
}

/**
 * The settings files that apply where Bulbboard runs `claude agents` (the home folder), highest first,
 * as Claude Code ranks them: managed settings (managed-settings.d/*.json in reverse alphabetical order,
 * since later ones win, then managed-settings.json), then the local file, then the user file (which, in
 * the home folder, is also the project file).
 */
async function settingsFiles({ home, managedDir }: AgentViewInputs): Promise<SettingsFile[]> {
  const tilde = (file: string) => `~/${path.relative(home, file).split(path.sep).join('/')}`;
  const dropIns = await readdir(path.join(managedDir, 'managed-settings.d')).catch(() => [] as string[]);
  const managed = [
    ...dropIns
      .filter((name) => name.endsWith('.json') && !name.startsWith('.'))
      .sort()
      .reverse()
      .map((name) => path.join(managedDir, 'managed-settings.d', name)),
    path.join(managedDir, 'managed-settings.json'),
  ].map((file) => ({ file, shown: `the managed settings (${file})`, managed: true }));
  const own = [path.join(home, '.claude', 'settings.local.json'), path.join(home, '.claude', 'settings.json')].map((file) => ({ file, shown: tilde(file), managed: false }));
  return [...managed, ...own];
}

async function readSettings(file: string): Promise<Record<string, unknown> | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
    return isRecord(raw) ? raw : null;
  } catch {
    // Missing or not JSON: Claude Code would not apply it either.
    return null;
  }
}

/**
 * Where background sessions are turned off, or null while they are on. The highest file that sets
 * disableAgentView decides it; the variable counts from the highest settings `env` block that sets it,
 * else from the environment. Either one on is enough.
 */
export async function agentViewOff(inputs: AgentViewInputs): Promise<AgentViewOff | null> {
  let setting: { on: boolean; at: SettingsFile } | null = null;
  let variable: { on: boolean; at: SettingsFile | null; value: string } | null = null;
  for (const at of await settingsFiles(inputs)) {
    const settings = await readSettings(at.file);
    if (!settings) continue;
    if (!setting && typeof settings[SETTING] === 'boolean') setting = { on: settings[SETTING], at };
    const env = isRecord(settings.env) ? settings.env : null;
    if (!variable && env && typeof env[VARIABLE] === 'string') variable = { on: turnsOn(env[VARIABLE]), at, value: env[VARIABLE] };
  }
  const own = inputs.env[VARIABLE];
  if (!variable && own !== undefined) variable = { on: turnsOn(own), at: null, value: own };

  if (setting?.on) return { where: `${SETTING} is true in ${setting.at.shown}`, managed: setting.at.managed };
  if (variable?.on) {
    const where = variable.at ? `env in ${variable.at.shown}` : "Bulbboard's environment";
    return { where: `${VARIABLE}=${variable.value} in ${where}`, managed: variable.at?.managed ?? false };
  }
  return null;
}

/** The reason the sessions read gives, shown by `bulbboard sessions`, on Health and in Calls for you. */
export function agentViewOffMessage(off: AgentViewOff): string {
  const fix = off.managed
    ? 'Your administrator set this; only they can turn background sessions on again.'
    : 'Remove that setting to turn them on again; Bulbboard notices by itself.';
  return `${AGENT_VIEW_OFF}${off.where}. Bulbboard lists, starts and wakes sessions only through them. ${fix}`;
}
