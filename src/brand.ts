import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

/**
 * The product's names, in one place. The CLI (bin/bulbboard.mjs), the status line (bin/statusline.mjs), the
 * page (public/brand.js) and the Mac app (mac/Bulbboard.swift) run without this file and keep their own
 * copy of these values and of chooseAppDir; test/brand.test.ts holds the copies equal, and
 * test/old-name.test.ts keeps every other name out of the repo.
 */

/** The name people see. */
export const NAME = 'Bulbboard';
/** The command, and bin/<CLI>.mjs. */
export const CLI = 'bulbboard';
/** The data folder's name under ~/.config. */
export const CONFIG_DIR = 'bulbboard';
/** Before every environment variable: <ENV_PREFIX>HOME, <ENV_PREFIX>TOKEN, ... */
export const ENV_PREFIX = 'BULBBOARD_';
/** The macOS LaunchAgent (Start at login), and its plist in ~/Library/LaunchAgents. */
export const LAUNCH_AGENT_LABEL = 'com.bulbboard.server';
/** The systemd user unit (Start at login on Linux). */
export const UNIT = 'bulbboard.service';
/**
 * The skills setup copies into ~/.claude/skills (the folders of skills/), named through these wherever a text names
 * one. Every skill of the package carries the prefix bulbboard-, so a skill of the person's own never has the same
 * name by chance (src/skillCopy.ts); test/skills.test.ts checks every name a session reads against skills/.
 */
export const PARK_FINDING = 'bulbboard-park-finding';
export const COUNCIL_REVIEW = 'bulbboard-council-review';
export const COUNCIL_ANALYSIS = 'bulbboard-council-analysis';
export const BACKLOG_CLEANUP = 'bulbboard-backlog-cleanup';
/**
 * The Mac app's bundle id, the one source of it: mac/build-app.sh reads it from here (or from lib/brand.js
 * in a package) into Info.plist. macOS ties the app's login item, its settings and its notification
 * permission to it.
 */
export const BUNDLE_ID = 'com.bulbboard.app';

/** Where the GitHub links point (README anchors, issues). */
export const REPO_URL = 'https://github.com/foxpixelhq/bulbboard';

/** The CLI's file name: bin/<CLI_FILE> in a clone. */
export const CLI_FILE = `${CLI}.mjs`;
/** The copy setup keeps of a file of yours it changes: <file><suffix>. */
export const BACKUP_SUFFIX = `.before-${CLI}`;

/** bin/<CLI>.mjs in a clone. */
export const cliFile = (projectRoot: string): string => path.join(projectRoot, 'bin', CLI_FILE);

/** <ENV_PREFIX><name> and its value from `env`; empty counts as not set. */
export function envSource(env: NodeJS.ProcessEnv, name: string): { name: string; value: string } | null {
  const full = `${ENV_PREFIX}${name}`;
  const value = env[full];
  return value ? { name: full, value } : null;
}

/** The value of <ENV_PREFIX><name>, as envSource finds it, or undefined. */
export const envVar = (env: NodeJS.ProcessEnv, name: string): string | undefined => envSource(env, name)?.value;

/** Where the data folder came from (chooseAppDir): <ENV_PREFIX>HOME, the folder that is there, or a new one. */
export type AppDirSource = 'env' | 'existing' | 'new';

export interface AppDirChoice {
  dir: string;
  source: AppDirSource;
}

export interface AppDirInputs {
  env: NodeJS.ProcessEnv;
  home: string;
  /** Whether a folder is there. */
  exists?: (dir: string) => boolean;
}

/** p with a leading ~ resolved against home; relative paths against the working folder. */
export function expandHomeIn(home: string, p: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return path.resolve(p);
}

/** The data folder, in this order: BULBBOARD_HOME; an existing ~/.config/<CONFIG_DIR>; else a new one. */
export function chooseAppDir({ env, home, exists = existsSync }: AppDirInputs): AppDirChoice {
  const set = envSource(env, 'HOME');
  if (set) return { dir: expandHomeIn(home, set.value), source: 'env' };
  const dir = path.join(home, '.config', CONFIG_DIR);
  return { dir, source: exists(dir) ? 'existing' : 'new' };
}

/** The data folder for this environment and this process's home (os.homedir, which follows HOME). */
export const appDirChoice = (env: NodeJS.ProcessEnv = process.env): AppDirChoice => chooseAppDir({ env, home: homedir() });
