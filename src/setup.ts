import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { type AgentCard, type AgentId, DEFAULT_AGENT, agentCards } from './agentChoice.ts';
import { CLI, LAUNCH_AGENT_LABEL, PARK_FINDING } from './brand.ts';
import { filesUnder, hashOf } from './skillCopy.ts';
import type { InstallKind } from './installKind.ts';
import { appPaths } from './paths.ts';
import { isRecord } from './parsers/errors.ts';
import type { Runner } from './run.ts';
import { type StatusLineKind, statusLineKind } from './statusLine.ts';
import { TIMING } from './timing.ts';

export { LAUNCH_AGENT_LABEL };

/** The plist of a LaunchAgent label (src/brand.ts has every label that is ours). */
export const launchAgentFile = (home: string, label: string): string => path.join(home, 'Library', 'LaunchAgents', `${label}.plist`);

/** Where Claude Code and macOS keep the things the installer may change. */
export function setupPaths(home: string) {
  return {
    claudeSettings: path.join(home, '.claude', 'settings.json'),
    claudeMd: path.join(home, '.claude', 'CLAUDE.md'),
    skill: path.join(home, '.claude', 'skills', PARK_FINDING, 'SKILL.md'),
    launchAgent: launchAgentFile(home, LAUNCH_AGENT_LABEL),
  };
}

/** Who Claude Code is signed in as. Only what the page shows; no tokens or ids. */
export interface AuthStatus {
  /** null when `claude auth status` did not answer in time. */
  loggedIn: boolean | null;
  method: string | null;
  provider: string | null;
  plan: string | null;
  email: string | null;
}

export type SetupCommand = 'npm run setup' | 'bulbboard setup';

/** A clone runs setup through npm; a package install has the command on PATH. */
export const setupCommandFor = (kind: InstallKind | null): SetupCommand => (kind === 'clone' ? 'npm run setup' : 'bulbboard setup');

/** The skills in ~/.claude/skills that are not what this version of Bulbboard ships; both empty when they all are. */
export interface SkillsReport {
  /** Installed, but a file of it differs from the package's: an older copy, or edits of your own. */
  stale: string[];
  /** In the package, not installed. */
  missing: string[];
  /** In the package and turned off on the Agents page (the setting turnedOffSkills): not installed on purpose, so not missing. */
  off: string[];
}

export interface SetupReport {
  /** The agent chosen in Settings (only claude for now). */
  agent: AgentId;
  /** Every agent the guide offers, and whether its program is on PATH (looked up, never run). */
  agents: AgentCard[];
  claudeVersion: string | null;
  auth: AuthStatus;
  git: string | null;
  node: string;
  /**
   * Whose status line runs: Bulbboard's (usage readings work), Bulbboard's around the person's own (`wrapped`: they work too),
   * Bulbboard's script that is no longer there (`stale`: a brew upgrade removed it), someone else's, or none (src/statusLine.ts).
   */
  statusLine: StatusLineKind;
  skill: boolean;
  /** The skills this version ships against the copies in ~/.claude/skills: which differ from the package's and which are not there. */
  skills: SkillsReport;
  /** What puts setup right again: `npm run setup` in a clone, `bulbboard setup` when Homebrew or npm installed Bulbboard (src/installKind.ts). */
  setupCommand: SetupCommand;
  /** ~/.claude/CLAUDE.md tells every session to use bulbboard-park-finding. */
  claudeMd: boolean;
  /** ~/.claude/CLAUDE.md imports the guardrails file. */
  guardrails: 'yes' | 'no';
  /** The folder on PATH where `bulbboard` is found, if any. */
  cli: string | null;
}

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Setup copies the skills into ~/.claude/skills (src/install.ts); an update of Bulbboard does not touch those
 * copies, so sessions keep following the old text until setup runs again. A hash of every file of each skill the
 * package ships, against the same files of the installed copy, says which ones are behind. Extra files in an
 * installed copy do not count. Without a skills folder in the package (`skillsDir` null), nothing is reported.
 */
export async function readSkills(home: string, skillsDir: string | null, turnedOff: readonly string[] = []): Promise<SkillsReport> {
  const report: SkillsReport = { stale: [], missing: [], off: [] };
  if (skillsDir === null) return report;
  const names = await readdir(skillsDir, { withFileTypes: true }).then(
    (entries) => entries.filter((e) => e.isDirectory()).map((e) => e.name).sort(),
    () => [],
  );
  for (const name of names) {
    const ours = path.join(skillsDir, name);
    const theirs = path.join(home, '.claude', 'skills', name);
    const files = await filesUnder(ours);
    if (files.length === 0) continue;
    // Turned off on purpose: never missing and never out of date, whatever is (or is not) in ~/.claude/skills.
    if (turnedOff.includes(name)) {
      report.off.push(name);
      continue;
    }
    const installed = await hashOf(theirs, files);
    if (installed === null) {
      // Not there at all, or one of its files is: a skill without its SKILL.md is missing, any other gap is a stale copy.
      (await exists(path.join(theirs, 'SKILL.md')) ? report.stale : report.missing).push(name);
    } else if (installed !== (await hashOf(ours, files))) report.stale.push(name);
  }
  return report;
}

/** What is installed, read only: nothing here changes a file. */
export async function readSetup(
  run: Runner,
  home: string,
  env: NodeJS.ProcessEnv = process.env,
  agent: AgentId = DEFAULT_AGENT,
  skillsDir: string | null = null,
  installKind: InstallKind | null = null,
  turnedOff: readonly string[] = [],
): Promise<SetupReport> {
  const paths = setupPaths(home);
  const [version, auth, git, settingsText, claudeMd, skill, skills] = await Promise.all([
    run('claude', ['--version'], { cwd: home, timeoutMs: 10_000 }),
    run('claude', ['auth', 'status', '--json'], { cwd: home, timeoutMs: 10_000 }),
    run('git', ['--version'], { cwd: home, timeoutMs: 10_000 }),
    readText(paths.claudeSettings),
    readText(paths.claudeMd),
    exists(paths.skill),
    readSkills(home, skillsDir, turnedOff),
  ]);

  let statusLine: SetupReport['statusLine'] = 'none';
  try {
    const settings: unknown = settingsText ? JSON.parse(settingsText) : null;
    statusLine = statusLineKind(isRecord(settings) && isRecord(settings.statusLine) ? settings.statusLine.command : undefined);
  } catch {
    // Unreadable settings: report none rather than guess.
  }

  let cli: string | null = null;
  for (const dir of (env.PATH ?? '').split(':').filter(Boolean)) {
    if (await exists(path.join(dir, CLI))) {
      cli = dir;
      break;
    }
  }

  return {
    agent,
    agents: agentCards(env),
    claudeVersion: version.code === 0 ? version.stdout.trim().split('\n')[0] ?? null : null,
    auth: parseAuth(auth),
    git: git.code === 0 ? (/\d+\.\d+(\.\d+)?/.exec(git.stdout)?.[0] ?? null) : null,
    node: process.version,
    statusLine,
    skill,
    skills,
    setupCommand: setupCommandFor(installKind),
    claudeMd: claudeMd?.includes(PARK_FINDING) ?? false,
    guardrails: guardrailsImport(claudeMd, appPaths(env).guardrailsMarkdown),
    cli,
  };
}

/** Whether ~/.claude/CLAUDE.md has the import of the guardrails file, as a whole line. */
export function guardrailsImport(claudeMd: string | null, markdown: string): SetupReport['guardrails'] {
  const lines = (claudeMd ?? '').split('\n');
  return lines.includes(`@${markdown}`) ? 'yes' : 'no';
}

/**
 * How long until the next setup read: TIMING.poll.setupMs once Claude Code and git are found, you are
 * signed in and the setup guide is finished or skipped; every minute while any of that is missing.
 * Installing through the page reads again at once (setup.apply), so only a change made elsewhere waits.
 */
export function setupIntervalMs(report: SetupReport | null, guideDone: boolean): number {
  const settled = guideDone && report !== null && report.claudeVersion !== null && report.git !== null && report.auth.loggedIn === true;
  return settled ? TIMING.poll.setupMs : TIMING.poll.setupMissingMs;
}

/**
 * `claude auth status --json`. A non-zero exit or a loggedIn that is not true is signed out; a
 * timeout is unknown, not signed out.
 */
export function parseAuth(result: { code: number | null; stdout: string; timedOut: boolean }): AuthStatus {
  const none: AuthStatus = { loggedIn: false, method: null, provider: null, plan: null, email: null };
  if (result.timedOut) return { ...none, loggedIn: null };
  let raw: unknown;
  try {
    raw = JSON.parse(result.stdout);
  } catch {
    return none;
  }
  if (!isRecord(raw)) return none;
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);
  return {
    loggedIn: result.code === 0 && raw.loggedIn === true,
    method: str(raw.authMethod),
    provider: str(raw.apiProvider),
    plan: str(raw.subscriptionType),
    email: str(raw.email),
  };
}
