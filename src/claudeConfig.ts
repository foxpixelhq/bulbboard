import { homedir } from 'node:os';
import path from 'node:path';

/**
 * Where Claude Code keeps its configuration: $CLAUDE_CONFIG_DIR when set, else ~/.claude (Claude Code's settings
 * docs, "Environment variables"). Its settings, CLAUDE.md, skills, plugins, mods and transcripts are all in it, so
 * every part of Bulbboard that reads or guards them asks here.
 */
export function claudeConfigDir(env: Record<string, string | undefined>, home: string = env.HOME || homedir()): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, '.claude');
}

/** Claude Code's global config file, folder trust included: .claude.json in $CLAUDE_CONFIG_DIR when set, else ~/.claude.json. */
export function claudeConfigFile(env: Record<string, string | undefined>, home: string = env.HOME || homedir()): string {
  const dir = env.CLAUDE_CONFIG_DIR?.trim();
  return dir ? path.join(dir, '.claude.json') : path.join(home, '.claude.json');
}
