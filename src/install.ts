import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { lstat, mkdir, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { BACKLOG_CLEANUP, BACKUP_SUFFIX, CLI, CLI_FILE, COUNCIL_ANALYSIS, COUNCIL_REVIEW, NAME, PARK_FINDING, cliFile } from './brand.ts';
import { readTurnedOff } from './builtinSkills.ts';
import { copySkill, copyState } from './skillCopy.ts';
import { type InstallInfo, installInfo, installPrefix } from './installKind.ts';
import { FOLDER_ADVICE, folderKind, proposeRoots, readFolderRisks, riskNote } from './macAccess.ts';
import { appBundle, appState, buildApp, builtFrom, removeApp, toolsProblem } from './macApp.ts';
import { DEFAULT_FINDINGS_DIR, appPaths } from './paths.ts';
import { isRecord } from './parsers/errors.ts';
import { SETTINGS } from './settings.ts';
import { launchAgentPlist as darwinLaunchAgentPlist } from './platform/darwin.ts';
import { type Platform, platformFor, whichIn } from './platform/index.ts';
import { LSOF_FIXED, lsofPath } from './platform/listenerOwner.ts';
import type { LoginTarget, StartAtLogin } from './platform/types.ts';
import type { Runner } from './run.ts';
import { serverPath } from './serverPath.ts';
import { shellInner, shellWords } from './shellQuote.ts';
import { parseOurStatusLine, statusLineText } from './statusLine.ts';
import { setupPaths } from './setup.ts';
import { writeAtomically } from './store.ts';
import { ownFolderTrust } from './trust.ts';

/** One change the installer would make. `apply` is absent when there is nothing to do. */
export type StepId = 'settings' | 'skill' | 'claude-md' | 'council-skills' | 'guardrails' | 'statusline' | 'cli' | 'runtime' | 'login' | 'app' | 'trust' | 'kept';

export interface Step {
  id: StepId;
  label: string;
  /** What will happen, or why nothing will. */
  detail: string;
  apply?: () => Promise<void>;
  /** Not a power of this install (the command of a Homebrew or npm install, which is on PATH already): the guide shows no item for it. */
  hidden?: boolean;
  /** Where the change fixes something that is wrong instead of switching a power on: the words of its button. */
  fix?: string;
}

export interface InstallContext {
  home: string;
  projectRoot: string;
  env: NodeJS.ProcessEnv;
  /** `git config --global user.name`, if any; becomes the operator name in a new settings file. */
  gitName: string | null;
  /** launchctl and friends; tests pass a recorder. */
  exec: (command: string, args: string[]) => Promise<{ code: number | null; stdout: string; stderr: string }>;
  /** Whether something already answers on the port (a server started with npm start). */
  portBusy: (port: number) => Promise<boolean>;
  uid: number;
  /** The node that runs setup (process.execPath). What is saved is stableNode() of it (installInfo below). */
  node: string;
  /**
   * How this copy was installed and the paths to save (src/installKind.ts), for a caller or a test that
   * already has them; else installInfo of projectRoot and node. projectRoot is where the code is (the skills
   * are read from it), never what is written into ~/.claude or ~/Library: that is info.stableRoot.
   */
  info?: InstallInfo;
  /** Which system's start at login (src/platform/); process.platform when absent. */
  os?: NodeJS.Platform;
  /** The platform itself, where a test passes one built on fakes; wins over os and exec. */
  platform?: Platform;
}

export interface InstallOptions {
  login: boolean;
  statusLine: boolean;
  skill: boolean;
  cli: boolean;
  guardrails: boolean;
  /** The Mac app in ~/Applications (src/macApp.ts); only on macOS. Not planned when absent: the setup guide on the page leaves it to `bulbboard app`. */
  app?: boolean;
  /**
   * A status line of the person's own is kept, and this offers to run it through Bulbboard's script, which records the usage and
   * prints its output unchanged. Only the page's button asks for it: `bulbboard setup --yes` never changes a line of your own.
   */
  wrapOwnStatusLine?: boolean;
  /**
   * Setup in a terminal (not the page): when the server on the port is Bulbboard's own login item, stop it
   * and start it again from the new file. The page leaves it running, as it is the page's own server.
   */
  restartLogin?: boolean;
  /**
   * What to do with a findings folder another tool filled (foreignFindings): 'adopt' reads it, 'own' (also when absent) saves
   * a folder of Bulbboard's own as the Findings folder setting. It only matters while the settings file is created.
   */
  findings?: 'adopt' | 'own';
}

/** A findings folder that holds files Bulbboard did not create: `dir` as `~/…`, `count` of its files. */
export interface ForeignFindings {
  dir: string;
  count: number;
}

/**
 * The default findings folder when it already holds files and this is the first setup (no settings file yet, so
 * nobody chose a folder and Bulbboard wrote nothing there): another tool's park-finding skill made them.
 * Null on any later run: the Findings folder was settled then.
 */
export async function foreignFindings(ctx: Pick<InstallContext, 'home' | 'env'>): Promise<ForeignFindings | null> {
  if ((await readText(appPaths(ctx.env).settings)) !== null) return null;
  return findingsIn(ctx.home);
}

/** The visible files of the default findings folder, or null when it holds none. */
async function findingsIn(home: string): Promise<ForeignFindings | null> {
  const dir = expandIn(home, DEFAULT_FINDINGS_DIR);
  try {
    const count = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && !e.name.startsWith('.')).length;
    return count > 0 ? { dir: tildeIn(home, dir), count } : null;
  } catch {
    return null;
  }
}

/** The folder of Bulbboard's own that 'own' saves as the Findings folder setting, as `~/…`. */
export const ownFindingsDir = (home: string, env: NodeJS.ProcessEnv): string => tildeIn(home, path.join(appPaths(env).dir, 'findings'));

/**
 * Whether the setup guide asks adopt or own, decided once when the server starts (before anything reads the
 * settings): the default findings folder holds files Bulbboard did not create, and nobody answered yet. That is
 * a first start with no settings file (foreignFindings), a first `bulbboard setup` that kept its own folder
 * (own is its default) while the guide has not ended, or a question an earlier start left pending. Null once the
 * guide holds an answer.
 */
export async function findingsOffer(o: {
  home: string;
  env: NodeJS.ProcessEnv;
  /** The Findings folder setting as the settings file has it when the server starts; undefined without a file. */
  savedFindingsDir: string | undefined;
  guide: { status: string | null; findings: string | null };
}): Promise<ForeignFindings | null> {
  // Asked at an earlier start and not answered yet: still asked, whatever was saved since.
  if (o.guide.findings === 'pending') return findingsIn(o.home);
  if (o.guide.findings !== null) return null;
  if (o.savedFindingsDir === undefined) return foreignFindings(o);
  if (o.guide.status !== null || expandIn(o.home, o.savedFindingsDir) !== expandIn(o.home, ownFindingsDir(o.home, o.env))) return null;
  return findingsIn(o.home);
}

/** A line of CLAUDE.md that already says where findings go: a park-finding skill of the user's own, or a findings inbox. */
export const FINDINGS_RULE = /park[-_ ]?finding|findings inbox/i;

/** The real machine: used by `npm run setup` and by the setup guide on the page. */
export async function installContext(projectRoot: string, env: NodeJS.ProcessEnv = process.env): Promise<InstallContext> {
  const exec: InstallContext['exec'] = (command, argv) =>
    new Promise((resolve) => {
      execFile(command, argv, (err, stdout, stderr) =>
        resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }),
      );
    });
  const portBusy = (port: number) =>
    new Promise<boolean>((resolve) => {
      const socket = connect({ host: '127.0.0.1', port }, () => {
        socket.end();
        resolve(true);
      });
      socket.on('error', () => resolve(false));
    });
  const gitName = (await exec('git', ['config', '--global', 'user.name'])).stdout.trim() || null;
  return { home: homedir(), projectRoot, env, gitName, exec, portBusy, uid: process.getuid?.() ?? 501, node: process.execPath };
}

/**
 * The global skills besides bulbboard-park-finding: the council review and analysis that any session in any repo
 * can start (docs/council.md), and bulbboard-backlog-cleanup, which the orchestrator runs when a plan item closes.
 * Copied from the clone's skills/ into ~/.claude/skills/<name>/ as bulbboard-park-finding is.
 */
export const COUNCIL_SKILLS = [COUNCIL_REVIEW, COUNCIL_ANALYSIS, BACKLOG_CLEANUP] as const;

/** A shipped skill: the clone's copy, its place in ~/.claude/skills, and what is there (src/builtinSkills.ts); null when the clone lacks it. */
async function shippedSkill(ctx: InstallContext, name: string) {
  const source = path.join(ctx.projectRoot, 'skills', name);
  const target = path.join(ctx.home, '.claude', 'skills', name);
  if ((await readText(path.join(source, 'SKILL.md'))) === null) return null;
  return { name, source, target, state: await copyState(source, target) };
}

/** Each council skill the clone ships. */
async function councilSkills(ctx: InstallContext) {
  return (await Promise.all(COUNCIL_SKILLS.map((name) => shippedSkill(ctx, name)))).filter((k) => k !== null);
}

/** Copies a skill as planned, unless meanwhile something not ours took its place. */
async function copyIfStillOurs(k: { source: string; target: string }) {
  const now = await copyState(k.source, k.target);
  if (now === 'none' || now === 'ours') await copySkill(k.source, k.target);
}

/** Why setup leaves same-named folders alone; `folders` are their places in ~/.claude/skills. */
const foreignNote = (folders: string[]) =>
  `${folders.join(' and ')} ${folders.length === 1 ? 'holds a skill' : 'hold skills'} Bulbboard did not write (or edited since), so setup leaves ${folders.length === 1 ? 'it' : 'them'} alone. Move ${folders.length === 1 ? 'it' : 'them'} away to have Bulbboard's copied there.`;

export const CLAUDE_MD_LINE =
  `- Anything you notice outside your current task (bug, UX, security, missing test, tech debt) goes to the ${PARK_FINDING} skill, not into the current branch.`;

/**
 * Two lines for ~/.claude/CLAUDE.md: how to record a guardrail, and the import of the active ones. The
 * import pulls the file Bulbboard writes into every session's memory.
 */
export function guardrailLines(cli: CliPair, guardrailsMarkdown: string): string {
  return `${guardrailLine(cli)}\n@${guardrailsMarkdown}\n`;
}

/** The node and the CLI script a path Bulbboard writes outside the package runs: the stable pair (installKind.ts). */
export interface CliPair {
  node: string;
  script: string;
}

const GUARDRAIL_HEAD = '- When the user corrects a mistake you could make again, record it once: ';
/** The command word of that line. */
const GUARDRAIL_WORD = 'guardrail';
const GUARDRAIL_TAIL = ` guardrail "<what went wrong>" --rule "<what to do instead>" (add --repo <repo> when it only applies there).`;


/** `'<node>' '<script>'`: the form every command Bulbboard writes outside the package takes. */
const quotedPair = (cli: CliPair) => `'${shellInner(cli.node)}' '${shellInner(cli.script)}'`;

/** Whether `file` is an absolute <somewhere>/bin/node: what the node of a pair of ours looks like. */
const isNodeFile = (file: string) => path.isAbsolute(file) && path.basename(file) === 'node';

/** The line that tells sessions how to record a guardrail, with the CLI of this install. */
function guardrailLine(cli: CliPair): string {
  return `${GUARDRAIL_HEAD}${quotedPair(cli)}${GUARDRAIL_TAIL}`;
}

/** Whether `file` is <somewhere>/bin/<our CLI file>. */
const isCliFile = (file: string) => path.isAbsolute(file) && path.basename(path.dirname(file)) === 'bin' && path.basename(file) === CLI_FILE;

/**
 * The CLI path a line Bulbboard wrote names, in the form of today (`'<node>' '<cli>'`) or the one before
 * (`'<cli>'`), whichever install and name wrote it; null for any other line.
 */
function guardrailLinePath(line: string): string | null {
  if (!line.startsWith(GUARDRAIL_HEAD) || !line.endsWith(GUARDRAIL_TAIL)) return null;
  const words = shellWords(line.slice(GUARDRAIL_HEAD.length, line.length - GUARDRAIL_TAIL.length));
  if (words === null || words.length > 2) return null;
  const [node, cli] = words.length === 2 ? [words[0]!, words[1]!] : [null, words[0]!];
  if (node !== null && !isNodeFile(node)) return null;
  return isCliFile(cli) ? cli : null;
}

/**
 * A line that runs a CLI file of ours with the guardrail command but is not one setup wrote:
 * edited by hand. Setup leaves it as it is and says so, and adds no second line beside it.
 */
function editedGuardrailLine(line: string): boolean {
  if (guardrailLinePath(line) !== null) return false;
  return line.includes(`/bin/${CLI_FILE}' ${GUARDRAIL_WORD} `) || line.includes(`/bin/${CLI_FILE} ${GUARDRAIL_WORD} `);
}

/** An import of a guardrails Markdown that is not the one setup writes for this data folder: edited by hand. */
function editedImport(line: string, markdown: string): boolean {
  if (line === `@${markdown}`) return false;
  return line.startsWith('@') && line.trimEnd().endsWith(`/${path.basename(markdown)}`);
}

export interface GuardrailLinesPlan {
  /** The whole file after the change; null when nothing changes. */
  next: string | null;
  /** What is rewritten in place, in words; null when nothing is. */
  rewrite: string | null;
  /** Lines added at the end. */
  added: string[];
  /** Lines that look like setup's but were edited by hand, with their numbers: left as they are. */
  edited: Array<{ n: number; line: string }>;
}

/**
 * The guardrail lines of ~/.claude/CLAUDE.md as setup leaves them. A line setup wrote (any install, the form
 * before the node was named) is rewritten in place to `cli` and today's names,
 * once: a second one of the same kind goes. Lines are added only
 * where none is: the instruction and the import on a file without the import, and never beside a line of
 * the same kind that was edited by hand. A second run finds nothing to do.
 */
export function planGuardrailLines(text: string, cli: CliPair, markdown: string): GuardrailLinesPlan {
  const current = guardrailLine(cli);
  const newImport = `@${markdown}`;
  const lines = text.split('\n');
  const edited = editedGuardrailLines(text, markdown);
  let hasLine = lines.includes(current);
  const hasImport = lines.includes(newImport);
  const fresh = !hasImport;
  const kept: string[] = [];
  const rewritten = { line: 0, import: 0 };
  for (const line of lines) {
    if (line !== current && guardrailLinePath(line) !== null) {
      rewritten.line++;
      if (!hasLine) kept.push(current);
      hasLine = true;
    } else if (line === newImport && kept.includes(newImport)) {
      rewritten.import++;
    } else kept.push(line);
  }
  const added: string[] = [];
  if (fresh && !hasLine && !edited.some((e) => editedGuardrailLine(e.line))) added.push(current);
  if (!hasImport && !edited.some((e) => editedImport(e.line, markdown))) added.push(newImport);
  const parts = [
    ...(rewritten.line > 0 ? [rewritten.line === 1 ? 'the line that says how to record one' : `${rewritten.line} lines that say how to record one`] : []),
    ...(rewritten.import > 0 ? [`${rewritten.import === 1 ? 'the import' : `${rewritten.import} imports`} of their file`] : []),
  ];
  const changed = parts.length > 0 || added.length > 0;
  let next = kept.join('\n');
  if (added.length > 0) next += `${next === '' || next.endsWith('\n') ? '' : '\n'}${added.map((line) => `${line}\n`).join('')}`;
  return { next: changed ? next : null, rewrite: parts.length > 0 ? parts.join(' and ') : null, added, edited };
}

/** The lines of `text` that look like setup's guardrail lines but were edited by hand, with their numbers. */
function editedGuardrailLines(text: string, markdown: string): GuardrailLinesPlan['edited'] {
  return text.split('\n').flatMap((line, i) => (editedGuardrailLine(line) || editedImport(line, markdown) ? [{ n: i + 1, line }] : []));
}

/** The sentence about lines edited by hand, which setup leaves (and --remove too); empty when there is none. */
function editedNote(edited: GuardrailLinesPlan['edited'], when: 'install' | 'remove' = 'install'): string {
  if (edited.length === 0) return '';
  const shown = edited.map((e) => `line ${e.n} (${e.line.trim().slice(0, 80)}${e.line.trim().length > 80 ? '…' : ''})`).join('; ');
  const them = edited.length === 1 ? 'it' : 'them';
  return when === 'remove'
    ? ` Left as edited by hand: ${shown}; delete ${them} yourself if you want ${them} gone.`
    : ` Left as edited by hand, so not added again: ${shown}. To have setup write ${them}, delete ${them} and run setup again.`;
}

async function appendLines(file: string, lines: string): Promise<void> {
  const current = (await readText(file)) ?? '';
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${current}${current === '' || current.endsWith('\n') ? '' : '\n'}${lines}`);
}

export const REPO_FOLDERS = ['Documents/GitHub', 'Developer', 'code', 'src', 'projects', 'repos', 'dev', 'GitHub'];

const tildeIn = (home: string, p: string) => (p === home ? '~' : p.startsWith(`${home}/`) ? `~/${p.slice(home.length + 1)}` : p);
const expandIn = (home: string, p: string) => (p === '~' ? home : p.startsWith('~/') ? path.join(home, p.slice(2)) : path.resolve(p));

/** " Note: …" naming the repo folders macOS protects or iCloud syncs, with the advice; '' when there are none. */
async function folderWarning(ctx: InstallContext, dirs: string[]): Promise<string> {
  const risky = (await readFolderRisks(dirs, ctx.home, ctx.exec, ctx.os ?? process.platform)).filter((r) => folderKind(r) !== 'plain');
  if (!risky.length) return '';
  return ` Note: ${risky.map((r) => `${tildeIn(ctx.home, r.path)} is ${riskNote(r)}`).join('; ')}. ${FOLDER_ADVICE}`;
}

async function readText(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function isDir(p: string): Promise<boolean> {
  try {
    return (await lstat(p)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The statusLine command setup writes: `'<node>' '<stableRoot>/bin/statusline.mjs'` (node is not looked up on PATH, which an nvm
 * session may not have), around `wraps`, the person's own command, when there is one (src/statusLine.ts).
 */
function statusLineCommand(cli: CliPair, wraps: string | null = null): string {
  return statusLineText(cli.node, path.join(path.dirname(cli.script), 'statusline.mjs'), wraps);
}

/** Whether `bin/<cli>` of `file` belongs to a Bulbboard package (clone, brew, npm): its package.json names it. */
function inBulbboardPackage(file: string): boolean {
  try {
    const pkg: unknown = JSON.parse(readFileSync(path.join(path.dirname(file), '..', 'package.json'), 'utf8'));
    return isRecord(pkg) && typeof pkg.name === 'string' && pkg.name === CLI;
  } catch {
    return false;
  }
}

/** The first lines of the command setup writes in ~/.local/bin; a file without them is somebody else's. */
const WRAPPER_HEAD = `#!/bin/sh\n# ${NAME}'s command, written by ${CLI} setup: it runs the Node setup recorded, whichever node is first on PATH.\n`;

/**
 * The command in ~/.local/bin: a small sh script that runs `cli.node` with `cli.script`. A link to
 * bin/bulbboard.mjs (what setup wrote before) runs `#!/usr/bin/env node`, the first node on PATH, which
 * a version manager's older default makes too old; this one runs the node setup recorded.
 */
export const cliWrapper = (cli: CliPair): string => `${WRAPPER_HEAD}exec ${quotedPair(cli)} "$@"\n`;

/** The pair a command of ours runs (cliWrapper, from any install), or null for any other text. */
export function wrapperPair(text: string): CliPair | null {
  if (!text.startsWith(WRAPPER_HEAD)) return null;
  const line = text.slice(WRAPPER_HEAD.length).replace(/\n$/, '');
  if (!line.startsWith('exec ') || !line.endsWith(' "$@"')) return null;
  const words = shellWords(line.slice('exec '.length, -' "$@"'.length));
  if (words?.length !== 2 || !isNodeFile(words[0]!) || !isCliFile(words[1]!)) return null;
  return { node: words[0]!, script: words[1]! };
}

/**
 * Whether `link`, the command in ~/.local/bin, is Bulbboard's, and what setup does with it: `current` is
 * this install's command; `stale` is one of ours to write again: a link (the form before) or a command
 * with another node, to this install's CLI, to one that is gone (the clone moved, brew upgraded) or to one
 * in another existing Bulbboard package (a clone that is now a brew install). Null when nothing is there.
 * A file or link that leads to no Bulbboard package is somebody else's: `foreign`. `was` says what is
 * there, for the step's words.
 */
async function ourCommand(link: string, want: CliPair): Promise<{ owner: 'current' | 'stale' | 'foreign'; was: string } | null> {
  let stat;
  try {
    stat = await lstat(link);
  } catch {
    return null;
  }
  const staleIfOurs = (script: string) => (script === want.script || !existsSync(script) || inBulbboardPackage(script) ? 'stale' : 'foreign');
  if (stat.isSymbolicLink()) {
    const existing = await readlink(link);
    const named = path.resolve(path.dirname(link), existing);
    return { owner: isCliFile(named) ? staleIfOurs(named) : 'foreign', was: `a link to ${existing}${existsSync(named) ? '' : ', which is gone (the clone moved, or brew upgraded)'}` };
  }
  const pair = stat.isFile() ? wrapperPair((await readText(link)) ?? '') : null;
  if (pair === null) return { owner: 'foreign', was: 'not Bulbboard’s' };
  if (pair.node === want.node && pair.script === want.script) return { owner: 'current', was: 'current' };
  return { owner: staleIfOurs(pair.script), was: `the command of another install (${pair.script} with ${pair.node})` };
}

/**
 * Writes the command (cliWrapper) at `link`, runnable, in place of whatever of ours is there: a temp file
 * renamed over it, which also replaces a link, so a failed write leaves the old command and never none.
 * ~/.local/bin is made first with the usual mode (writeAtomically would make it 700).
 */
async function writeCommand(link: string, cli: CliPair): Promise<void> {
  await mkdir(path.dirname(link), { recursive: true });
  await writeAtomically(link, cliWrapper(cli), 0o755);
}

async function readClaudeSettings(file: string): Promise<Record<string, unknown> | 'unreadable'> {
  const text = await readText(file);
  if (text === null) return {};
  try {
    const raw: unknown = JSON.parse(text);
    return isRecord(raw) ? raw : 'unreadable';
  } catch {
    return 'unreadable';
  }
}

/**
 * The copy of a file of the user's that setup keeps: <file>.before-bulbboard. A copy already there is the
 * original and must not be replaced by a copy of a file setup changed since.
 */
async function backupOf(file: string): Promise<{ file: string; exists: boolean }> {
  const backup = `${file}${BACKUP_SUFFIX}`;
  return { file: backup, exists: (await readText(backup)) !== null };
}

/** Keeps a copy of `file` the first time setup changes it (backupOf). */
async function keepCopy(file: string): Promise<void> {
  const backup = await backupOf(file);
  const original = await readText(file);
  if (original !== null && !backup.exists) await writeFile(backup.file, original, { mode: 0o600 });
}

/** Rewrites a file of the user's, keeping a copy of it as <file>.before-bulbboard the first time. */
async function writeWithCopy(file: string, text: string): Promise<void> {
  await keepCopy(file);
  await writeFile(file, text);
}

/** Writes Claude Code's settings with one key changed, keeping a copy of the original the first time. */
async function writeClaudeSettings(file: string, settings: Record<string, unknown>): Promise<void> {
  await keepCopy(file);
  await writeAtomically(file, `${JSON.stringify(settings, null, 2)}\n`, 0o600);
}

/** What setup saves outside the package for this install, or why it cannot (kind npx: nothing there stays). */
type Stable = { ok: true; info: InstallInfo; cli: CliPair; root: string } | { ok: false; reason: string };

/**
 * The stable pair for `ctx` (installInfo: opt paths for Homebrew, never /Cellar/): the node and
 * `<stableRoot>/bin/bulbboard.mjs` that every path written outside the package uses. For npx there is
 * none, and `what` says what is therefore not written.
 */
function stableOf(ctx: Pick<InstallContext, 'projectRoot' | 'node' | 'info'>, what: string): Stable {
  const info = ctx.info ?? installInfo({ root: ctx.projectRoot, execPath: ctx.node });
  if (info.stableRoot === null || info.node === null || info.script === null) {
    return {
      ok: false,
      reason:
        `Not written: Bulbboard runs from npx, whose cache is deleted without notice, so ${what} would stop working. ` +
        `Install it for good (npm i -g bulbboard, or brew install foxpixelhq/tap/bulbboard) and run bulbboard setup.`,
    };
  }
  return { ok: true, info, cli: { node: info.node, script: info.script }, root: info.stableRoot };
}

/** " Your node (v24.11.0 from nvm) is pinned to that version…" when node comes from a version manager; '' otherwise. */
const pinnedNote = (info: InstallInfo): string =>
  info.pinnedNode
    ? ` Your node (${info.pinnedNode.version} from ${info.pinnedNode.manager}) is pinned to that version: after you change versions, run setup again.`
    : '';

/**
 * The PATH Bulbboard's server gets where no terminal starts it (src/serverPath.ts): the folder of the claude
 * this environment finds, the folder of the node to save, then this environment's absolute PATH entries.
 */
export const serverPathFor = (env: NodeJS.ProcessEnv, node: string): string => serverPath(env.PATH, { claude: whichIn(env, 'claude'), node });

/** What the login item starts: the stable root and node, and the PATH it runs with (src/platform/types.ts LoginTarget). */
const loginTargetOf = (stable: Stable & { ok: true }, env: NodeJS.ProcessEnv): LoginTarget => ({
  projectRoot: stable.root,
  node: stable.cli.node,
  path: serverPathFor(env, stable.cli.node),
  env,
});

/** The LaunchAgent's text (src/platform/darwin.ts) for this install's stable node and script; throws for npx, which has none. */
export const launchAgentPlist = (ctx: Pick<InstallContext, 'projectRoot' | 'env' | 'node' | 'info'>): string => {
  const stable = stableOf(ctx, 'start at login');
  if (!stable.ok) throw new Error(stable.reason);
  return darwinLaunchAgentPlist(loginTargetOf(stable, ctx.env));
};

/** ctx.exec as a Runner (launchctl and the app's build go through it, so tests pass a recorder). */
function runnerOf(ctx: Pick<InstallContext, 'exec'>): Runner {
  return async (command, args) => ({ ...(await ctx.exec(command, args)), timedOut: false, spawnError: null, durationMs: 0, truncated: false });
}

/** The platform setup and the settings dialog act on: ctx.os, its commands through ctx.exec when given. */
function platformOf(ctx: Pick<InstallContext, 'home' | 'env'> & Partial<Pick<InstallContext, 'os' | 'exec' | 'uid' | 'platform'>>): Platform {
  if (ctx.platform) return ctx.platform;
  const runner: Runner | undefined = ctx.exec ? runnerOf({ exec: ctx.exec }) : undefined;
  return platformFor(ctx.os ?? process.platform, {
    home: ctx.home,
    env: ctx.env,
    ...(runner ? { run: runner } : {}),
    ...(ctx.uid === undefined ? {} : { uid: ctx.uid }),
  });
}

/**
 * Start at login, from the settings dialog: writes or removes the LaunchAgent, and nothing else. The
 * server that answers the page is this one, so launchctl is left alone: bootstrap would start a second
 * server beside it, and bootout of the login item would stop it. The change takes effect at the next
 * login; the Mac app's Quit (Stop everything) or a logout stops the server that runs now.
 */
export async function setStartAtLogin(
  ctx: Pick<InstallContext, 'home' | 'projectRoot' | 'env' | 'node'> & Partial<Pick<InstallContext, 'os' | 'exec' | 'uid' | 'platform' | 'info'>>,
  on: boolean,
): Promise<{ ok: true; message: string } | { ok: false; code: 'invalid' | 'failed'; message: string }> {
  const platform = platformOf(ctx);
  const login = platform.startAtLogin;
  if (!login) return { ok: false, code: 'invalid', message: platform.noStartAtLogin ?? 'Start at login is not available here.' };
  const current = await readText(login.file);
  if (!on) {
    if (!login.status().on) return { ok: true, message: 'Bulbboard already does not start at login.' };
    const problem = await login.disable();
    if (problem) return { ok: false, code: 'failed', message: problem };
    return { ok: true, message: 'Bulbboard no longer starts at login. The server keeps running until you stop it or log out.' };
  }
  const stable = stableOf(ctx, 'start at login');
  if (!stable.ok) return { ok: false, code: 'invalid', message: stable.reason };
  const target = loginTargetOf(stable, ctx.env);
  if (login.status().on && current === login.text(target) && login.intact?.() !== false) return { ok: true, message: 'Bulbboard already starts at login.' };
  const problem = await login.enable(target);
  if (problem) return { ok: false, code: 'failed', message: problem };
  return {
    ok: true,
    message: `Bulbboard's server starts at your next login, from ${target.projectRoot}. Its log is ${path.join(appPaths(ctx.env).dir, 'server.log')}.`,
  };
}

/**
 * The pid of Bulbboard's own login item when it is what listens on `port`: the service manager has it
 * running and the listener on the port is that very process. Null when anything else holds the port or
 * it cannot be told (no lsof): such a server is left alone.
 */
async function ownLoginItem(ctx: InstallContext, login: StartAtLogin, port: number): Promise<number | null> {
  const service = await login.service(10_000);
  if (!service.loaded || service.pid === null) return null;
  const lsof = platformOf(ctx).os === 'darwin' ? LSOF_FIXED : lsofPath(ctx.env);
  if (lsof === null) return null;
  const listening = await ctx.exec(lsof, ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']);
  return listening.code === 0 && listening.stdout.split(/\s+/).includes(String(service.pid)) ? service.pid : null;
}

/** The Mac app step: build it into ~/Applications, or say why not (no Swift compiler, npx) or that it is current. */
async function appStep(ctx: InstallContext): Promise<Step> {
  const bundle = appBundle(ctx.home);
  const label = 'Mac app';
  const stable = stableOf(ctx, 'the Mac app');
  if (!stable.ok) return { id: 'app', label, detail: stable.reason };
  const tools = await toolsProblem(ctx.env, runnerOf(ctx));
  if (tools) return { id: 'app', label, detail: `Skipped: ${tools}` };
  const state = await appState(ctx.home, stable.root);
  if (state.installed && !state.stale) return { id: 'app', label, detail: `${bundle} is up to date.` };
  return {
    id: 'app', label,
    detail: state.installed
      ? `Rebuild ${bundle}: it was built from another mac/Bulbboard.swift than this install has. About 20 s with swiftc, nothing is downloaded. Quit the app first, and open it again afterwards.`
      : `Build ${bundle} from mac/Bulbboard.swift with swiftc: a window with the page and a lamp on the menu bar. About 20 s, nothing is downloaded.`,
    apply: async () => {
      const built = await buildApp({ home: ctx.home, root: ctx.projectRoot, stableRoot: stable.root, env: ctx.env, run: runnerOf(ctx), os: 'darwin' });
      if (!built.ok) throw new Error(built.message);
    },
  };
}

/**
 * The runtime step on its own: `bulbboard` (src/openApp.ts) records it before it opens the app, whose server
 * starts with it, and changes nothing else.
 */
export async function runtimeStep(ctx: InstallContext): Promise<Step> {
  // The kind, node and root this setup ran with, for the Mac app: it starts the server without a terminal, so
  // it cannot know where an nvm node or a moved clone is. The stable pair (opt for Homebrew, never /Cellar/);
  // a new setup run after an upgrade or a move sets it. An entry of the older form ({node, root}, no kind) is
  // written again once, in this form.
  const app = appPaths(ctx.env);
  const runtimeStable = stableOf(ctx, 'the Mac app’s record');
  if (!runtimeStable.ok) return { id: 'runtime', label: 'Runtime', detail: runtimeStable.reason };
  const want = { kind: runtimeStable.info.kind, node: runtimeStable.cli.node, root: runtimeStable.root, path: serverPathFor(ctx.env, runtimeStable.cli.node) };
  let saved: unknown = null;
  try {
    saved = JSON.parse((await readText(app.runtime)) ?? 'null');
  } catch {
    // Unreadable: written again.
  }
  const pinned = pinnedNote(runtimeStable.info);
  return isRecord(saved) && saved.kind === want.kind && saved.node === want.node && saved.root === want.root && saved.path === want.path
    ? { id: 'runtime', label: 'Runtime', detail: `${app.runtime} names this node, install and PATH.${pinned}` }
    : {
        id: 'runtime', label: 'Runtime',
        detail: `Remember ${want.kind} install ${want.root} with ${want.node}, and this terminal's PATH with the folder of claude first, in ${app.runtime}: the Mac app starts the server with them, and finds an install that moved.${pinned}`,
        apply: () => writeAtomically(app.runtime, `${JSON.stringify(want, null, 2)}\n`, 0o600),
      };
}

/** Everything `npm run setup` would do, in order. Nothing is changed until a step's apply runs. */
export async function planInstall(ctx: InstallContext, options: InstallOptions): Promise<Step[]> {
  const steps: Step[] = [];
  const app = appPaths(ctx.env);
  const claude = setupPaths(ctx.home);

  // Settings: only when there is no file yet, so a re-run never overwrites your choices.
  const settingsText = await readText(app.settings);
  if (settingsText === null) {
    const existing: string[] = [];
    for (const folder of REPO_FOLDERS) if (await isDir(path.join(ctx.home, folder))) existing.push(path.join(ctx.home, folder));
    const roots = proposeRoots(ctx.home, existing, existing.slice(0, 3));
    const initial: Record<string, unknown> = {};
    if (roots.length) initial.roots = roots.map((p) => tildeIn(ctx.home, p));
    if (ctx.gitName && SETTINGS.operatorName.pattern.test(ctx.gitName)) initial.operatorName = ctx.gitName;
    // A findings folder another tool filled is not ours to show as new findings or to change: its own folder, unless adopted.
    const foreign = await foreignFindings(ctx);
    let findingsNote = '';
    if (foreign) {
      const files = `${foreign.count} file${foreign.count === 1 ? '' : 's'}`;
      if (options.findings === 'adopt') {
        findingsNote = ` ${foreign.dir} holds ${files} that Bulbboard did not create. Use my existing findings: the Inbox shows them, and sessions add new ones there. Your files stay where they are.`;
      } else {
        initial.findingsDir = ownFindingsDir(ctx.home, ctx.env);
        findingsNote = ` ${foreign.dir} holds ${files} that Bulbboard did not create. Start with an empty Inbox: your ${files} stay where they are, and Bulbboard uses its own folder ${initial.findingsDir} (rerun setup with --adopt-findings to use your existing findings instead).`;
      }
    }
    steps.push({
      id: 'settings', label: 'Settings',
      detail: `Create ${app.settings} with ${Object.keys(initial).length ? JSON.stringify(initial) : 'the defaults'}. Change them on the page later.${findingsNote}${await folderWarning(ctx, roots)}`,
      apply: () => writeAtomically(app.settings, `${JSON.stringify(initial, null, 2)}\n`, 0o600),
    });
  } else {
    let roots: string[] = [...SETTINGS.roots.default];
    try {
      const saved: unknown = JSON.parse(settingsText);
      if (isRecord(saved) && Array.isArray(saved.roots)) roots = saved.roots.filter((r): r is string => typeof r === 'string');
    } catch {
      // Unreadable: the server reports it; the defaults are what it falls back to.
    }
    steps.push({ id: 'settings', label: 'Settings', detail: `${app.settings} exists, left as is.${await folderWarning(ctx, roots.map((r) => expandIn(ctx.home, r)))}` });
  }

  // Skills turned off on the Agents page stay off: setup neither copies nor replaces them (src/builtinSkills.ts).
  const turnedOff = await readTurnedOff(app.settings);
  const parkOff = turnedOff.includes(PARK_FINDING);

  if (options.skill) {
    const park = await shippedSkill(ctx, PARK_FINDING);
    const step = (detail: string, apply?: () => Promise<void>): Step => ({ id: 'skill', label: 'Findings skill', detail, ...(apply ? { apply } : {}) });
    steps.push(
      parkOff
        ? step(`${PARK_FINDING} is turned off on the Agents page, so setup leaves it out. Turn it on there to have it copied again.`)
        : park === null || park.state === 'current'
          ? step(`${claude.skill} is up to date.`)
          : park.state === 'foreign'
            ? step(foreignNote([park.target]))
            : step(`${park.state === 'none' ? 'Copy' : 'Update'} ${PARK_FINDING} to ${park.target}.`, () => copyIfStillOurs(park)),
    );
    const memory = (await readText(claude.claudeMd)) ?? '';
    const own = memory.split('\n').find((line) => FINDINGS_RULE.test(line));
    steps.push(
      memory.includes(PARK_FINDING)
        ? { id: 'claude-md', label: 'CLAUDE.md', detail: `${claude.claudeMd} already mentions ${PARK_FINDING}.` }
        : own !== undefined
          ? {
              id: 'claude-md', label: 'CLAUDE.md',
              detail: `${claude.claudeMd} already has a findings or park rule of your own, so it is kept and no second rule is added: "${own.trim().slice(0, 80)}${own.trim().length > 80 ? '…' : ''}"`,
            }
          : parkOff
          ? { id: 'claude-md', label: 'CLAUDE.md', detail: `${PARK_FINDING} is turned off, so no line about it is added to CLAUDE.md.` }
          : {
              id: 'claude-md', label: 'CLAUDE.md',
              detail: `Add one line to ${claude.claudeMd}: "${CLAUDE_MD_LINE.slice(2, 70)}…"`,
              apply: () => appendLines(claude.claudeMd, `${CLAUDE_MD_LINE}\n`),
            },
    );
  }

  if (options.skill) {
    const shipped = await councilSkills(ctx);
    const on = shipped.filter((k) => !turnedOff.includes(k.name));
    const left = shipped.filter((k) => turnedOff.includes(k.name)).map((k) => k.name);
    const foreign = on.filter((k) => k.state === 'foreign');
    const skills = on.filter((k) => k.state !== 'foreign');
    const todo = skills.filter((k) => k.state !== 'current');
    const where = path.join(ctx.home, '.claude', 'skills');
    const said = (list: Array<{ name: string }>) => (list.length < 3 ? list.map((k) => k.name).join(' and ') : `${list.slice(0, -1).map((k) => k.name).join(', ')} and ${list.at(-1)!.name}`);
    const leftOut = left.length ? ` ${left.join(' and ')} ${left.length === 1 ? 'is' : 'are'} turned off on the Agents page, so setup leaves ${left.length === 1 ? 'it' : 'them'} out.` : '';
    const notOurs = foreign.length ? ` ${foreignNote(foreign.map((k) => k.target))}` : '';
    const copy = todo.filter((k) => k.state === 'none');
    const update = todo.filter((k) => k.state === 'ours');
    steps.push(
      todo.length === 0
        ? { id: 'council-skills', label: 'Council skills', detail: `${skills.length ? `${said(skills)} in ${where} ${skills.length === 1 ? 'is' : 'are'} up to date.` : 'None to copy.'}${notOurs}${leftOut}` }
        : {
            id: 'council-skills',
            label: 'Council skills',
            detail: `${[copy.length ? `Copy ${said(copy)}` : '', update.length ? `Update ${said(update)}` : ''].filter(Boolean).join('; ')} ${copy.length ? 'to' : 'in'} ${where}, so every session can start a council review or analysis, and the orchestrator can clean up the backlog.${notOurs}${leftOut}`,
            apply: async () => {
              for (const k of todo) await copyIfStillOurs(k);
            },
          },
    );
  }

  const guardrailStable = stableOf(ctx, 'the guardrail line');
  if (options.guardrails && !guardrailStable.ok) {
    steps.push({ id: 'guardrails', label: 'Guardrails', detail: guardrailStable.reason });
  } else if (options.guardrails && guardrailStable.ok) {
    const memory = (await readText(claude.claudeMd)) ?? '';
    const cli = guardrailStable.cli;
    const plan = planGuardrailLines(memory, cli, app.guardrailsMarkdown);
    const left = editedNote(plan.edited);
    if (plan.rewrite) {
      // A clone that moved, a brew install, or an older line: only the lines Bulbboard wrote change, in
      // place, to this install's node and CLI and today's names. A copy of the file is kept once.
      steps.push({
        id: 'guardrails', label: 'Guardrails',
        detail:
          `Repoint the guardrail lines Bulbboard wrote in ${claude.claudeMd} (${plan.rewrite}) at ${quotedPair(cli)} guardrail and @${app.guardrailsMarkdown}, ` +
          `leaving every other line; a copy of the file is kept as ${path.basename((await backupOf(claude.claudeMd)).file)}.${left}`,
        apply: async () => {
          const again = planGuardrailLines((await readText(claude.claudeMd)) ?? '', cli, app.guardrailsMarkdown);
          if (again.next !== null) await writeWithCopy(claude.claudeMd, again.next);
        },
      });
    } else if (plan.next !== null) {
      steps.push({
        id: 'guardrails', label: 'Guardrails',
        detail:
          `Add ${plan.added.length === 2 ? 'two lines' : 'one line'} to ${claude.claudeMd}: ` +
          `${plan.added.map((line) => (line.startsWith('@') ? line : 'how to record a guardrail')).join(', and ')}, so new sessions start with the active guardrails.${left}`,
        apply: () => appendLines(claude.claudeMd, plan.added.map((line) => `${line}\n`).join('')),
      });
    } else {
      steps.push({ id: 'guardrails', label: 'Guardrails', detail: `${claude.claudeMd} already imports the guardrails.${left}` });
    }
  }

  const statusStable = stableOf(ctx, 'the status line');
  if (options.statusLine && !statusStable.ok) {
    steps.push({ id: 'statusline', label: 'Status line', detail: statusStable.reason });
  } else if (options.statusLine && statusStable.ok) {
    const settings = await readClaudeSettings(claude.claudeSettings);
    const command = statusLineCommand(statusStable.cli);
    const current = settings === 'unreadable' ? undefined : isRecord(settings.statusLine) ? settings.statusLine.command : undefined;
    const ours = parseOurStatusLine(current);
    if (settings === 'unreadable') {
      steps.push({ id: 'statusline', label: 'Status line', detail: `${claude.claudeSettings} is not valid JSON; left alone. Plan usage stays unknown.` });
    } else if (current === command) {
      steps.push({ id: 'statusline', label: 'Status line', detail: 'Bulbboard’s status line is set.' });
    } else if (current !== undefined && ours === null) {
      if (typeof current === 'string' && options.wrapOwnStatusLine) {
        // One button keeps the person's own line and adds the reading: Bulbboard's script runs it with the same input
        // and prints what it prints (bin/statusline.mjs --wrap). Undo puts the command back as it was.
        const wrapped = statusLineCommand(statusStable.cli, current);
        steps.push({
          id: 'statusline', label: 'Status line',
          detail: `Keep your own status line and add the reading: statusLine in ${claude.claudeSettings} runs ${wrapped}, which runs ${current} with the same input, prints its output unchanged and records the usage (a copy of the file is kept as ${path.basename((await backupOf(claude.claudeSettings)).file)}). Undo puts ${current} back.`,
          apply: async () => {
            const fresh = await readClaudeSettings(claude.claudeSettings);
            if (fresh === 'unreadable') throw new Error(`${claude.claudeSettings} became unreadable`);
            const before = isRecord(fresh.statusLine) ? fresh.statusLine : {};
            if (before.command !== current) throw new Error(`The status line in ${claude.claudeSettings} changed since it was read; look at the new plan and try again.`);
            await writeClaudeSettings(claude.claudeSettings, { ...fresh, statusLine: { ...before, type: 'command', command: wrapped } });
          },
        });
      } else {
        steps.push({
          id: 'statusline', label: 'Status line',
          detail: `You have your own status line, so it is kept. For plan usage, add the reading to it from Plan usage in the setup guide (it keeps your output as it is), or have it also pipe its input to ${command}.`,
        });
      }
    } else {
      const target = statusLineCommand(statusStable.cli, ours?.wraps ?? null);
      steps.push({
        id: 'statusline', label: 'Status line',
        detail:
          current === target
            ? `Bulbboard’s status line is set around your own: it runs ${ours?.wraps} and prints its output unchanged.`
            : `${current === undefined ? 'Set' : `Repoint (it names ${String(current)}, ${ours !== null && !existsSync(ours.script) ? 'which is gone' : ours?.node && !existsSync(ours.node) ? 'whose node is gone' : 'an older form or another install'})`} statusLine in ${claude.claudeSettings} to ${target} (a copy of the file is kept as ${path.basename((await backupOf(claude.claudeSettings)).file)}).`,
        apply:
          current === target
            ? undefined
            : async () => {
                const fresh = await readClaudeSettings(claude.claudeSettings);
                if (fresh === 'unreadable') throw new Error(`${claude.claudeSettings} became unreadable`);
                // Ours already (an older form, a moved clone, another install): keep what else is in it, such as padding.
                const before = isRecord(fresh.statusLine) ? fresh.statusLine : {};
                // Around the person's own line, the refresh stays theirs; Bulbboard's own line refreshes every 30 seconds.
                await writeClaudeSettings(claude.claudeSettings, {
                  ...fresh,
                  statusLine: { ...before, type: 'command', command: target, ...(ours?.wraps ? {} : { refreshInterval: 30 }) },
                });
              },
      });
    }
  }

  const cliStable = stableOf(ctx, 'the command link');
  if (options.cli && !cliStable.ok) {
    steps.push({ id: 'cli', label: 'Command', detail: cliStable.reason });
  } else if (options.cli && cliStable.ok) {
    const bin = path.join(ctx.home, '.local', 'bin');
    const link = path.join(bin, CLI);
    const cli = cliStable.cli;
    const onPath = (ctx.env.PATH ?? '').split(':').includes(bin);
    const found = await ourCommand(link, cli);
    const runs = `runs ${cli.script} with ${cli.node}, whichever node is first on PATH`;
    const npmPrefix = cliStable.info.kind === 'npm' ? installPrefix(cliStable.info) : null;
    const packaged = cliStable.info.kind === 'homebrew' || cliStable.info.kind === 'npm';
    if (found !== null && npmPrefix !== null && path.join(npmPrefix, 'bin') === bin) {
      // npm's prefix is ~/.local: the link there is npm's own, made and removed by npm, not by setup.
      steps.push({ id: 'cli', label: 'Command', detail: `${link} is npm's own link to this install; left alone.`, hidden: true });
    } else if (packaged) {
      // Homebrew and npm put bulbboard on PATH themselves. A command of Bulbboard's own in ~/.local/bin comes first on
      // PATH, so brew warns that it shadows the installed one and `bulbboard` would run whichever version wrote it:
      // setup writes none, and takes one of its own away.
      const by = cliStable.info.kind === 'homebrew' ? 'Homebrew' : 'npm';
      if (found !== null && found.owner !== 'foreign') {
        steps.push({
          id: 'cli', label: 'Command',
          detail: `${link} is Bulbboard's own copy of the command. ${by} already puts ${CLI} on your PATH, and this one comes first and hides the installed version: remove it.`,
          fix: 'Remove the old command',
          apply: () => rm(link),
        });
      } else {
        steps.push({
          id: 'cli', label: 'Command', hidden: true,
          detail: found === null ? `${by} puts ${CLI} on your PATH; setup writes no command in ${bin}.` : `${link} exists and is not Bulbboard's; left alone.`,
        });
      }
    } else if (found?.owner === 'current') steps.push({ id: 'cli', label: 'Command', detail: `${link} is set: it ${runs}.` });
    else if (found?.owner === 'foreign') steps.push({ id: 'cli', label: 'Command', detail: `${link} exists and is not Bulbboard's; left alone.` });
    else if (found?.owner === 'stale') {
      steps.push({ id: 'cli', label: 'Command', detail: `${link} is ${found.was}; write it again as a small script that ${runs}.`, apply: () => writeCommand(link, cli) });
    } else {
      steps.push({
        id: 'cli', label: 'Command',
        detail: `Write ${link}, a small script that ${runs}.${onPath ? '' : ` ${bin} is not on your PATH; add it to use "${CLI}" in a terminal.`}`,
        apply: () => writeCommand(link, cli),
      });
    }
  }

  steps.push(await runtimeStep(ctx));

  const login = options.login ? platformOf(ctx).startAtLogin : null;
  const loginStable = stableOf(ctx, 'start at login');
  if (login && !loginStable.ok) {
    steps.push({ id: 'login', label: 'Start at login', detail: loginStable.reason });
  } else if (login && loginStable.ok) {
    const target = loginTargetOf(loginStable, ctx.env);
    const text = login.text(target);
    const current = await readText(login.file);
    if (current === text && login.status().on && login.intact?.() !== false) {
      steps.push({ id: 'login', label: 'Start at login', detail: `${login.file} is up to date.` });
    } else {
      const settingsPort = Number((JSON.parse((await readText(app.settings)) ?? '{}') as { port?: unknown }).port) || SETTINGS.port.default;
      const busy = await ctx.portBusy(settingsPort);
      // Checked before anything is stopped: a busy port that is our own job's is no reason to leave it down.
      const ownPid = busy ? await ownLoginItem(ctx, login, settingsPort) : null;
      if (ownPid !== null) {
        const restart = options.restartLogin === true;
        steps.push({
          id: 'login', label: 'Start at login',
          detail: restart
            ? `Port ${settingsPort} is held by Bulbboard's own login item (pid ${ownPid}). Write ${login.file}, then ${login.manager} stops it and starts it again from the new file: Bulbboard is down for a few seconds. Logs go to ${path.join(app.dir, 'server.log')}.`
            : `Port ${settingsPort} is held by Bulbboard's own login item (pid ${ownPid}), which keeps running. Write ${login.file}; it is used the next time the login item starts. In a terminal, bulbboard setup restarts it.`,
          apply: () => login.install(target, { start: restart, replace: restart }),
        });
      } else {
        steps.push({
          id: 'login', label: 'Start at login',
          detail: busy
            ? `Write ${login.file}. Port ${settingsPort} is in use (npm start?), so it is not started now: stop that server, then run ${login.startCommand}.`
            : `Write ${login.file} and start Bulbboard with ${login.manager}. Logs go to ${path.join(app.dir, 'server.log')}.`,
          apply: () => login.install(target, { start: !busy, replace: current !== null }),
        });
      }
    }
  }

  if (options.app && platformOf(ctx).os === 'darwin') steps.push(await appStep(ctx));

  // Claude Code's trust for Bulbboard's own two folders, as its trust prompt would give it (src/trust.ts):
  // the orchestrator and reviews start there. No other folder; repos are trusted on the page.
  const trust = await ownFolderTrust([app.orchestrator, app.reviews], { home: ctx.home, env: ctx.env, backupDir: path.join(app.dir, 'trust-backups') });
  steps.push({ id: 'trust', label: 'Folder trust', detail: trust.detail, ...(trust.apply ? { apply: trust.apply } : {}) });
  return steps;
}

/** What `npm run setup -- --remove` takes back. Findings, settings and the token are always kept. */
export async function planRemove(ctx: InstallContext): Promise<Step[]> {
  const steps: Step[] = [];
  const claude = setupPaths(ctx.home);

  const login = platformOf(ctx).startAtLogin;
  if (login && (await readText(login.status().file)) !== null) {
    steps.push({
      id: 'login', label: 'Start at login',
      detail: login.manager === 'launchctl' ? `Stop Bulbboard's LaunchAgent and remove ${login.status().file}.` : `Stop Bulbboard's login item and remove ${login.status().file}.`,
      apply: () => login.uninstall(),
    });
  }

  if ((await builtFrom(appBundle(ctx.home))) !== null) {
    steps.push({
      id: 'app', label: 'Mac app',
      detail: `Remove ${appBundle(ctx.home)}. Quit the app first if it is open: it keeps running until you do. Its settings stay.`,
      apply: async () => {
        await removeApp(ctx.home);
      },
    });
  }

  const settings = await readClaudeSettings(claude.claudeSettings);
  // What --remove recognises as ours is the same as setup's, in both forms; for npx (nothing stable) the running pair stands in.
  const mine: CliPair = (() => {
    const stable = stableOf(ctx, '');
    return stable.ok ? stable.cli : { node: ctx.node, script: cliFile(ctx.projectRoot) };
  })();
  const lineCommand = settings !== 'unreadable' && isRecord(settings.statusLine) ? settings.statusLine.command : undefined;
  if (typeof lineCommand === 'string' && (lineCommand === statusLineCommand(mine) || parseOurStatusLine(lineCommand) !== null)) {
    const wraps = parseOurStatusLine(lineCommand)?.wraps ?? null;
    steps.push({
      id: 'statusline', label: 'Status line',
      detail: wraps === null ? `Remove Bulbboard's statusLine from ${claude.claudeSettings}.` : `Put your own status line back in ${claude.claudeSettings}: its command ${wraps}, exactly as it was.`,
      apply: async () => {
        const fresh = await readClaudeSettings(claude.claudeSettings);
        if (fresh === 'unreadable') return;
        const { statusLine: line, ...rest } = fresh;
        // Around your own line: only the command changes back; whatever else is in the entry (padding, refresh) is yours.
        await writeClaudeSettings(claude.claudeSettings, wraps === null ? rest : { ...rest, statusLine: { ...(isRecord(line) ? line : {}), command: wraps } });
      },
    });
  }

  // A skill you edited is yours now, as is one Bulbboard did not write: only a copy of ours, unedited, goes.
  const mineToRemove = (k: { state: string } | null) => k !== null && (k.state === 'current' || k.state === 'ours');
  const park = await shippedSkill(ctx, PARK_FINDING);
  if (park && mineToRemove(park)) {
    steps.push({ id: 'skill', label: 'Findings skill', detail: `Remove ${park.target}.`, apply: () => rm(park.target, { recursive: true }) });
  }

  const ourCouncil = (await councilSkills(ctx)).filter(mineToRemove);
  if (ourCouncil.length) {
    steps.push({
      id: 'council-skills',
      label: 'Council skills',
      detail: `Remove ${ourCouncil.map((k) => k.target).join(' and ')}.`,
      apply: async () => {
        for (const k of ourCouncil) await rm(k.target, { recursive: true });
      },
    });
  }

  // The two lines Bulbboard wrote, from whichever clone wrote them; no other line. One edited by hand stays.
  const markdown = appPaths(ctx.env).guardrailsMarkdown;
  const writtenBySetup = (line: string) => line === `@${markdown}` || guardrailLinePath(line) !== null;
  const claudeMdText = (await readText(claude.claudeMd)) ?? '';
  const left = editedNote(editedGuardrailLines(claudeMdText, markdown), 'remove');
  if (claudeMdText.split('\n').some(writtenBySetup)) {
    steps.push({
      id: 'guardrails', label: 'Guardrails',
      detail: `Remove the guardrail lines from ${claude.claudeMd}. The guardrails stay in ${appPaths(ctx.env).guardrails}.${left}`,
      apply: async () => {
        const current = (await readText(claude.claudeMd)) ?? '';
        await writeFile(claude.claudeMd, current.split('\n').filter((line) => !writtenBySetup(line)).join('\n'));
      },
    });
  } else if (left) {
    steps.push({ id: 'guardrails', label: 'Guardrails', detail: `Nothing Bulbboard wrote is left in ${claude.claudeMd}.${left}` });
  }

  const memory = await readText(claude.claudeMd);
  if (memory?.includes(CLAUDE_MD_LINE)) {
    steps.push({
      id: 'claude-md', label: 'CLAUDE.md',
      detail: `Remove the ${PARK_FINDING} line from ${claude.claudeMd}.`,
      apply: async () => {
        const current = (await readText(claude.claudeMd)) ?? '';
        await writeFile(claude.claudeMd, current.replace(`${CLAUDE_MD_LINE}\n`, '').replace(CLAUDE_MD_LINE, ''));
      },
    });
  }

  const link = path.join(ctx.home, '.local', 'bin', CLI);
  const command = await ourCommand(link, mine);
  if (command !== null && command.owner !== 'foreign') {
    steps.push({ id: 'cli', label: 'Command', detail: `Remove the command ${link}.`, apply: () => rm(link) });
  }

  const app = appPaths(ctx.env);
  if ((await readText(app.runtime)) !== null) {
    steps.push({ id: 'runtime', label: 'Runtime', detail: `Remove ${app.runtime}, where the Mac app finds node and the clone.`, apply: () => rm(app.runtime, { force: true }) });
  }
  const kept = (await readdir(app.dir).catch(() => [])).length ? ` ${app.dir} (settings, token, usage readings) is kept too.` : '';
  steps.push({ id: 'kept', label: 'Kept', detail: `Findings stay in ~/.claude/findings.${kept}` });
  return steps;
}
