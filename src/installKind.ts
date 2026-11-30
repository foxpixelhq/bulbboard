// How this copy of Bulbboard was installed, and the node path to save outside the package, stable across
// upgrades. Pure: the file system is injected, so tests need no real Homebrew, npm prefix or clone.
// Used by setup (src/install.ts: login item, statusLine, guardrail line, command link, runtime.json) and by
// the server for the hooks and the `cli` of every brief (src/main.ts, sessionPair).
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type InstallKind = 'homebrew' | 'clone' | 'npx' | 'npm' | 'unknown';

/** The three questions installInfo asks of the disk. `undefined` means "not there / cannot say". */
export interface InstallFs {
  exists(p: string): boolean;
  readText(p: string): string | undefined;
  realpath(p: string): string | undefined;
}

export const realInstallFs: InstallFs = {
  exists: (p) => existsSync(p),
  readText: (p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  },
  realpath: (p) => {
    try {
      return realpathSync(p);
    } catch {
      return undefined;
    }
  },
};

/** A node a version manager owns: the path names one version, so it goes stale when that version goes. */
export interface PinnedNode {
  manager: 'nvm' | 'fnm' | 'volta' | 'asdf' | 'mise';
  /** `v24.11.0`, when the path says it. */
  version: string;
}

export interface StableNode {
  /** What to save: opt/node for a Homebrew node, the same path for anything else. */
  path: string;
  /** Set for nvm, fnm, volta, asdf and mise: setup tells the user to run it again after a version change. */
  pinned?: PinnedNode;
}

const CELLAR_NODE = /^(.*)\/Cellar\/(node(?:@\d+)?)\/[^/]+\/bin\/node$/;

const MANAGERS: [PinnedNode['manager'], RegExp][] = [
  ['nvm', /\/\.nvm\/versions\/node\/(v?\d[^/]*)\//],
  ['fnm', /\/fnm\/node-versions\/(v?\d[^/]*)\//],
  ['volta', /\/\.volta\/tools\/image\/node\/(v?\d[^/]*)\//],
  ['asdf', /\/\.asdf\/installs\/nodejs\/(v?\d[^/]*)\//],
  ['mise', /\/mise\/installs\/node\/(v?\d[^/]*)\//],
];

/**
 * `execPath` (process.execPath) as a path that survives an upgrade. A Homebrew node is reported as
 * `<prefix>/Cellar/node/<version>/bin/node`, which `brew upgrade node` deletes: it becomes
 * `<prefix>/opt/node/bin/node` (the same for `node@NN`), but only when opt leads to the very same file.
 * A version manager's path is kept and marked pinned. Anything else is returned as it is.
 */
export function stableNode(execPath: string, fs: InstallFs = realInstallFs): StableNode {
  const cellar = CELLAR_NODE.exec(execPath);
  if (cellar) {
    const opt = `${cellar[1]}/opt/${cellar[2]}/bin/node`;
    const there = fs.realpath(opt);
    if (there !== undefined && there === (fs.realpath(execPath) ?? execPath)) return { path: opt };
    return { path: execPath };
  }
  for (const [manager, re] of MANAGERS) {
    const m = re.exec(execPath);
    if (!m) continue;
    const raw = m[1] as string;
    return { path: execPath, pinned: { manager, version: raw.startsWith('v') ? raw : `v${raw}` } };
  }
  return { path: execPath };
}

export interface InstallInfo {
  kind: InstallKind;
  /** Where the running code is. */
  root: string;
  /** What to save outside the package; null for npx, which has nothing stable. */
  stableRoot: string | null;
  /** The node to save; null for npx. */
  node: string | null;
  pinnedNode?: PinnedNode;
  /** `<stableRoot>/bin/bulbboard.mjs`; null for npx. */
  script: string | null;
}

export interface InstallInfoInput {
  /** The package root (the folder with package.json). Default: the parent of the folder this file is in. */
  root?: string;
  execPath?: string;
  fs?: InstallFs;
}

const defaultRoot = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isHomebrew(root: string, fs: InstallFs): boolean {
  const text = fs.readText(`${root}/install.json`);
  if (text === undefined) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && (parsed as { kind?: unknown }).kind === 'homebrew';
  } catch {
    return false;
  }
}

function isNpmGlobal(root: string, fs: InstallFs): boolean {
  const suffix = '/lib/node_modules/bulbboard';
  if (!root.endsWith(suffix)) return false;
  const link = `${root.slice(0, -suffix.length)}/bin/bulbboard`;
  const target = fs.realpath(link);
  const ours = fs.realpath(`${root}/bin/bulbboard.mjs`);
  return target !== undefined && ours !== undefined && target === ours;
}

/** For a Homebrew root `<prefix>/Cellar/bulbboard/X/<rest>`, `<prefix>/opt/bulbboard/<rest>`, if it leads back to root. */
function homebrewStableRoot(root: string, fs: InstallFs): string {
  const m = /^(.*)\/Cellar\/bulbboard\/[^/]+\/(.+)$/.exec(root);
  if (!m) return root;
  const opt = `${m[1]}/opt/bulbboard/${m[2]}`;
  const there = fs.realpath(opt);
  return there !== undefined && there === (fs.realpath(root) ?? root) ? opt : root;
}

/** Order of 4.1: install.json (homebrew), .git (clone: a directory, or a worktree's file), /_npx/, npm prefix, else unknown. */
export function installInfo(input: InstallInfoInput = {}): InstallInfo {
  const root = input.root ?? defaultRoot();
  const execPath = input.execPath ?? process.execPath;
  const fs = input.fs ?? realInstallFs;

  let kind: InstallKind = 'unknown';
  if (isHomebrew(root, fs)) kind = 'homebrew';
  else if (fs.exists(`${root}/.git`)) kind = 'clone';
  else if (root.replaceAll('\\', '/').includes('/_npx/')) kind = 'npx';
  else if (isNpmGlobal(root, fs)) kind = 'npm';

  if (kind === 'npx') return { kind, root, stableRoot: null, node: null, script: null };
  const stableRoot = kind === 'homebrew' ? homebrewStableRoot(root, fs) : root;
  const node = stableNode(execPath, fs);
  return {
    kind,
    root,
    stableRoot,
    node: node.path,
    ...(node.pinned ? { pinnedNode: node.pinned } : {}),
    script: `${stableRoot}/bin/bulbboard.mjs`,
  };
}

/**
 * The node and CLI script a running server hands to sessions (the SessionStart hook, the `cli` of every brief):
 * the stable pair, so a worker that keeps it through a long conversation still finds it after `brew upgrade`
 * removed the Cellar of the old version. Under npx there is no stable pair; the running one
 * stands in, which lasts as long as that server does.
 */
export function sessionPair(info: InstallInfo, running: { node: string; script: string }): { node: string; script: string } {
  return info.node !== null && info.script !== null ? { node: info.node, script: info.script } : running;
}

/**
 * The prefix a Homebrew or npm install lives under: `/opt/homebrew` for a root under its Cellar (or the opt link
 * saved for it), `/usr/local` for `/usr/local/lib/node_modules/bulbboard`. Null for a clone, npx or unknown,
 * which have none. The page names it ("Installed by npm (/usr/local)"), and the update's binaries are looked for in its bin.
 */
export function installPrefix(info: Pick<InstallInfo, 'kind' | 'root' | 'stableRoot'>): string | null {
  if (info.kind === 'homebrew') {
    return /^(.*)\/Cellar\/bulbboard\//.exec(info.root)?.[1] ?? /^(.*)\/opt\/bulbboard\//.exec(info.stableRoot ?? '')?.[1] ?? null;
  }
  if (info.kind === 'npm') return info.root.endsWith('/lib/node_modules/bulbboard') ? info.root.slice(0, -'/lib/node_modules/bulbboard'.length) : null;
  return null;
}
