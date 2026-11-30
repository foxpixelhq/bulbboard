import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { MIN_CLAUDE_VERSION, olderThanMinimum, versionIn } from './claudeVersion.ts';
import { installInfo, type InstallInfo, type InstallKind } from './installKind.ts';
import { packageVersion } from './updates.ts';

/** What `bulbboard --version` reports: no server and no token are needed for any of it. */
export interface VersionInfo {
  version: string;
  kind: InstallKind;
  root: string;
  node: string;
  claude: { version: string | null; minimum: string; ok: boolean | null };
}

const KIND_NAME: Record<InstallKind, string> = { homebrew: 'Homebrew', clone: 'clone', npx: 'npx', npm: 'npm', unknown: 'unknown install' };

/** The output of `claude --version`, or null when claude is not on the PATH or does not answer in time. */
export function claudeOutput(): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('claude', ['--version'], { timeout: 10_000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

export async function versionInfo(root: string, deps: { claude?: () => Promise<string | null>; install?: InstallInfo } = {}): Promise<VersionInfo> {
  const install = deps.install ?? installInfo({ root });
  const version = packageVersion(readFileSync(path.join(root, 'package.json'), 'utf8')) ?? 'unknown';
  const claude = versionIn((await (deps.claude ?? claudeOutput)()) ?? '');
  const old = olderThanMinimum(claude);
  return { version, kind: install.kind, root: install.root, node: process.versions.node, claude: { version: claude, minimum: MIN_CLAUDE_VERSION, ok: old === null ? null : !old } };
}

/** `bulbboard 0.60.0 (clone, /path)`, and a second line with Node and Claude Code. */
export function versionText(info: VersionInfo): string {
  const claude = info.claude.version === null ? 'Claude Code not found' : `Claude Code ${info.claude.version} (minimum ${info.claude.minimum}${info.claude.ok === false ? ', older' : ''})`;
  return `bulbboard ${info.version} (${KIND_NAME[info.kind]}, ${info.root})\nNode v${info.node}, ${claude}`;
}
