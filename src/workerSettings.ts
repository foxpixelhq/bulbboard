// What a worker Bulbboard starts gets besides its task and brief, passed with --settings the way the
// orchestrator gets its anchor hook (src/anchorHook.ts), so nothing is written to the user's settings files:
//
// - A push, a merge and a pull request ask the person: the brief's "do not push unless the task says
//   so" is then held by the harness too. Ask, not deny, so a task that may push still can: the prompt reaches
//   the person as Calls for you. Two layers. permissions.ask rules hold the plain commands; Claude Code
//   matches the command text only, so `git -C dir push`, `env git push` or `bash -c "git push"` slip past
//   them. So a PreToolUse hook on the shell tools (`anchor --outward ask`) reads each command the way a shell
//   would (src/outwardCommand.ts) and answers "ask" for any form of them; a hook "ask" holds over allow rules
//   (docs/claude-dependencies.md). A command it cannot read is refused ("deny") back to the worker with how
//   to write it so it can, and the person is not asked: deny never lets through what ask would have held.
//   It fails towards asking: a check that cannot finish asks, a hook that cannot run prints "ask" from its
//   own command line, and one that times out blocks the call (onFailure "block").
// - A command that starts a program outside the session or keeps one running after it (nohup, setsid, `&`,
//   launchctl, at, crontab, osascript's do shell script, open -a …), writes Bulbboard's own files or Claude Code's
//   configuration (protectedPlaces), or moves a branch other than the worker's own (src/refGuard.ts), is refused
//   back to the worker by the same shell hook ("deny"), and nobody is asked: such a
//   program would run as no session's, and the server takes that for the person (src/personOnly.ts). A PreToolUse
//   hook on Edit and Write (`anchor --protect`) refuses their writes to those files the same way, and refuses
//   when it cannot run.
// - permissions.allow for one exact command, `bulbboard sync-main` (SYNC_MAIN_RULE): the worker merges the
//   default branch into its own branch without a prompt, while `git merge` keeps asking. The command checks
//   the rest when it runs, the Settings switch included (src/syncMain.ts). The same for `bulbboard push-branch`
//   (PUSH_BRANCH_RULE): the worker pushes its own branch and opens or updates its pull request, while `git push`
//   and `gh pr create` keep asking and `gh pr merge` too: merging stays with the person (src/pushBranch.ts).
//   A read-only worker gets neither.
// - A SessionStart hook on `compact` that gives the worker its brief again after a compaction, which can
//   drop it from the conversation: the brief is the end of the first message, found in the transcript.
// - For a read-only task (`bulbboard start --read-only`): commit, push, merge and pull request denied, by
//   the deny rules and by the same shell hook answering "deny" (`anchor --outward deny`) for any form of them,
//   and a PreToolUse hook that refuses Edit and Write outside the job's tmp dir and the findings folder.
//   It fails closed: a hook that cannot start, errs or times out refuses the write (`|| exit 2` and
//   onFailure "block"). File-edit tools only: shell commands that write files are not held by it.
//
// Which kind a session is comes from its brief: the text a start goes out with, or, on a resume, the
// first message of its transcript. A session without a brief (one started without a task, one taken
// over from a terminal) gets none of this.
import { readFileSync } from 'node:fs';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { BRIEF_MARK, literalCli, READ_ONLY_MARK, UNCHECKED_RETRY, readableCommands } from './workerBrief.ts';
import { HOOK_TIMEOUT_S, forSubagent } from './anchorHook.ts';
import { CONFIG_DIR, envSource, expandHomeIn } from './brand.ts';
import { claudeConfigDir, claudeConfigFile } from './claudeConfig.ts';
import { type GitTree, gitTreeAt } from './gitTree.ts';
import { checkCommand, protectedPlace, readScript, sessionShell, type Finding, type ProtectedPlace, type ShellContext } from './outwardCommand.ts';
import { DEFAULT_FINDINGS_DIR, appPaths } from './paths.ts';
import { KNOWN_REPOS_FILE, knownRepos, ownBranch, refDecision, refFacts, refTargets } from './refGuard.ts';

export type BriefKind = 'worker' | 'read-only';

/** What leaves the machine: asked of the person for a worker, refused for a read-only one. */
export const OUTWARD = ['Bash(git push:*)', 'Bash(git merge:*)', 'Bash(gh pr create:*)', 'Bash(gh pr merge:*)'] as const;
/** The one command a worker may run without a prompt: exactly this text, no arguments (src/syncMain.ts). */
export const SYNC_MAIN_RULE = 'Bash(bulbboard sync-main)';
/** The other one: exactly this text, no arguments; it pushes the worker's own branch and opens or updates its pull request (src/pushBranch.ts). */
export const PUSH_BRANCH_RULE = 'Bash(bulbboard push-branch)';
/** What a read-only worker may not do either, though it stays on the machine. */
export const READ_ONLY_DENY = [...OUTWARD, 'Bash(git commit:*)'] as const;
/** The tools the read-only hook looks at: every built-in tool that writes a file. */
export const WRITE_TOOLS = 'Edit|Write|MultiEdit|NotebookEdit';
/** The tools that run a shell command (`tool_input.command`): the outward hook reads each one. */
export const SHELL_TOOLS = 'Bash|Monitor';
/** How much of a brief goes back after a compaction: under Claude Code's 10,000-character cap for additionalContext. */
export const MAX_HOOK_BRIEF = 9_000;
/** How much of a transcript's head is read for its first message. */
const HEAD_BYTES = 512 * 1024;

/**
 * The brief at the end of `text` (a task with its brief after it, or a brief alone) and its kind, or null.
 * The last mark that follows a blank line wins: the task comes before the brief, and the repo guardrails after
 * it are one line each, so a mark written into either cannot stand in for the real one.
 */
export function briefIn(text: string): { kind: BriefKind; brief: string } | null {
  const padded = `\n\n${text}`;
  const worker = padded.lastIndexOf(`\n\n${BRIEF_MARK}`);
  const readOnly = padded.lastIndexOf(`\n\n${READ_ONLY_MARK}`);
  const at = Math.max(worker, readOnly);
  if (at === -1) return null;
  return { kind: at === readOnly ? 'read-only' : 'worker', brief: padded.slice(at + 2) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The first message of the main conversation in a transcript's head, as a person or Bulbboard typed it: a
 * user line that is text, not a tool result, a subagent's or Claude Code's own (meta). Null when none.
 */
export function firstMessage(head: string): string | null {
  return firstUserText(head, false) as string | null;
}

/** firstMessage; `strict`: 'garbled' when a line that may be a user message comes before it and is not JSON. */
function firstUserText(head: string, strict: boolean): string | null | 'garbled' {
  for (const line of head.split('\n')) {
    if (!line.includes('"user"')) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      if (strict) return 'garbled';
      continue;
    }
    if (!isRecord(entry) || entry.type !== 'user' || entry.isSidechain === true || entry.isMeta === true || !isRecord(entry.message)) continue;
    const content = entry.message.content;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content.filter(isRecord) : [];
    if (blocks.some((b) => b.type === 'tool_result')) continue;
    const words = blocks.map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n');
    if (words.trim() === '' || words.trimStart().startsWith('<')) continue;
    return words;
  }
  return null;
}

/** The start of a file, up to HEAD_BYTES; null when it cannot be read. */
async function head(file: string): Promise<string | null> {
  let handle;
  try {
    handle = await open(file, 'r');
    const buffer = Buffer.alloc(HEAD_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/** The brief in a transcript's first message, or null. */
export async function briefInTranscript(file: string): Promise<{ kind: BriefKind; brief: string } | null> {
  const found = await transcriptBrief(file);
  return typeof found === 'object' ? found : null;
}

/**
 * The brief in a transcript's first message; 'none' for a first message without one; 'unreadable' for a
 * file that cannot be read, whose head holds no whole first message (cut at HEAD_BYTES), or where a line
 * that may be a user message before it is not JSON (cut or rewritten).
 */
export async function transcriptBrief(file: string): Promise<{ kind: BriefKind; brief: string } | 'none' | 'unreadable'> {
  const text = await head(file);
  if (text === null) return 'unreadable';
  const first = firstUserText(text, true);
  if (first === 'garbled' || (first === null && Buffer.byteLength(text) >= HEAD_BYTES)) return 'unreadable';
  return first === null ? 'none' : (briefIn(first) ?? 'none');
}

/**
 * The settings a resumed session gets, and a note for the resume's answer. The kind Bulbboard kept at the
 * start decides (src/workerKinds.ts). Only a session it has no kind for (one started before kinds were
 * kept, or taken over from a terminal) is judged by its transcript, and the note says so; one whose
 * transcript cannot be read either is resumed without worker settings, and the note says that.
 */
export async function resumeSettings(
  kept: 'worker' | 'read-only' | 'none' | null,
  transcript: () => Promise<{ kind: BriefKind } | 'none' | 'unreadable'>,
  hooks: WorkerHooks,
): Promise<{ settings?: Record<string, unknown>; note?: string }> {
  if (kept === 'none') return {};
  if (kept) return { settings: workerSettings(kept, hooks) };
  const found = await transcript();
  if (found === 'none') return {};
  if (found === 'unreadable') {
    return { note: 'Bulbboard has no record of how this session was started and could not read the first message of its transcript, so it resumed without worker settings (no push prompts, no read-only guard).' };
  }
  return {
    settings: workerSettings(found.kind, hooks),
    note: `Bulbboard has no record of how this session was started; it gave it ${found.kind === 'read-only' ? 'read-only' : 'worker'} settings from the brief in its transcript.`,
  };
}

/**
 * Where a conversation's transcript is: ~/.claude/projects/<cwd with every non-alphanumeric as "->/<id>.jsonl,
 * else in another project folder (a worker that moved into a worktree). Null when there is none.
 */
export async function transcriptOf(projectsDir: string, sessionId: string, cwd: string): Promise<string | null> {
  if (!/^[\w-]{1,80}$/.test(sessionId)) return null;
  const name = `${sessionId}.jsonl`;
  const exists = (file: string) => stat(file).then((s) => s.isFile(), () => false);
  const own = path.join(projectsDir, cwd.replace(/[^A-Za-z0-9]/g, '-'), name);
  if (await exists(own)) return own;
  let folders: string[] = [];
  try {
    folders = await readdir(projectsDir);
  } catch {
    // No projects folder yet.
  }
  for (const folder of folders) if (await exists(path.join(projectsDir, folder, name))) return path.join(projectsDir, folder, name);
  return null;
}

/** A path as one word for a shell. */
const quote = (p: string) => `'${p.replaceAll("'", "'\\''")}'`;

export interface WorkerHooks {
  /** The node and the CLI script the hooks run, as the orchestrator's anchor hook does. */
  node: string;
  script: string;
  /** Where the bulbboard-park-finding skill writes: a read-only worker may write there too. */
  findingsDir: string;
}

/** The command of the compaction hook: prints the brief as additionalContext, never holds the session back. */
export function briefHookCommand(node: string, script: string): string {
  return `${quote(node)} ${quote(script)} anchor --worker || true`;
}

/** The command of the read-only hook: refuses a write outside the allowed folders, and refuses it too when it cannot run. */
export function guardHookCommand(node: string, script: string, findingsDir: string): string {
  const refuse = `{ echo 'Bulbboard could not check this write, so it is refused: this is a read-only task.' >&2; exit 2; }`;
  return `${quote(node)} ${quote(script)} anchor --guard ${quote(findingsDir)} || ${refuse}`;
}

/** What the outward hook answers: a worker asks the person, a read-only one is refused. */
export type OutwardAnswer = 'ask' | 'deny';

/** Why a shell command is held, as the person (ask) or the session (deny) reads it. */
export function outwardReason(answer: OutwardAnswer, what: string): string {
  return answer === 'ask'
    ? `Bulbboard: a worker asks you before a push, a merge or a pull request, and this command may do one (${what}).`
    : `This is a read-only task: no push, merge, pull request or commit, and this command may do one (${what}).`;
}

/**
 * Why a shell command is refused back to the session when Bulbboard could not check it (it could not run, or not
 * finish in OUTWARD_BUDGET_MS): never a question to the person, who may not be there, and nothing a rewrite would
 * fix, so the session runs it again and stops after a few in a row (UNCHECKED_RETRY, the briefs say the same).
 * No single quote: the hook's command line prints it inside one.
 */
export function outwardUnchecked(answer: OutwardAnswer, what?: string): string {
  const after = answer === 'ask' ? 'A push, a merge or a pull request still asks the person.' : 'This is a read-only task: no push, merge, pull request or commit.';
  return `Bulbboard could not check this command${what ? ` (${what})` : ''}, so it did not run and nobody was asked. ${UNCHECKED_RETRY} ${after}`;
}

/**
 * Why a command Bulbboard cannot read is refused back to the session that wrote it: what it could not read, and how to
 * write it, with Bulbboard's CLI by the path the hook itself runs from (`cli`), the same the brief names.
 */
export function unreadableReason(answer: OutwardAnswer, what: string, cli?: string): string {
  const after = answer === 'ask' ? 'A push, a merge or a pull request still asks the person.' : 'This is a read-only task: no push, merge, pull request or commit.';
  return `Bulbboard cannot read this command, so it did not run and nobody was asked (${what}). Write it so Bulbboard can read it and run it again: ${readableCommands(cli)}. ${after}`;
}

/** Why a command is refused back to the worker for good: it leaves the session, or changes Bulbboard's own files. */
export function refusedReason(what: string): string {
  return (
    `Bulbboard refused this command, and nobody was asked: ${what}. A worker may not start a program that leaves its session or keeps running after the command, ` +
    "may not change Bulbboard's own files (its data folder, what starts it at login, the app, the install) or Claude Code's configuration, and moves no branch but its own. " +
    "Do the task without it; a long run goes in the Bash tool's run_in_background."
  );
}

/** The hook's answer to what the check found: the person is asked only for an outward command; a check that could not finish goes back to the session. */
export function outwardAnswer(found: Finding, answer: OutwardAnswer, cli?: string): string {
  if (found.kind === 'refused') return outwardOutput('deny', refusedReason(found.what));
  if (found.kind === 'unreadable') return outwardOutput('deny', unreadableReason(answer, found.what, cli));
  if (found.kind === 'unchecked') return outwardOutput('deny', outwardUnchecked(answer, found.what));
  const also = found.kind === 'outward' && found.unreadable ? ` Bulbboard could not read all of it (${found.unreadable}).` : '';
  return outwardOutput(answer, `${outwardReason(answer, found.what)}${also}`);
}

/** The PreToolUse answer that holds a shell command. */
export function outwardOutput(answer: OutwardAnswer, reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: answer, permissionDecisionReason: reason } });
}

/**
 * The command of the outward hook. When Bulbboard cannot run, the shell prints the same answer itself, so a
 * hook that fails refuses the command back to the session, never lets it through and never asks the person.
 * The reason has no single quote.
 */
export function outwardHookCommand(node: string, script: string, answer: OutwardAnswer, findingsDir?: string): string {
  const fallback = outwardOutput('deny', outwardUnchecked(answer));
  return `${quote(node)} ${quote(script)} anchor --outward ${answer}${findingsArg(findingsDir)} || echo ${quote(fallback)}`;
}

/** The findings folder for a hook's command line, which a worker may write inside Claude Code's folder; nothing without one. */
const findingsArg = (findingsDir: string | undefined) => (findingsDir ? ` --findings ${quote(findingsDir)}` : '');

/**
 * What `anchor --outward <answer>` prints for a shell tool call: the answer when the command may push, merge
 * or open or merge a pull request (a read-only one: commit too), or when it cannot be checked; nothing
 * otherwise, which leaves the call to the usual permission rules (the `bulbboard sync-main` allow rule).
 */
/** How long the outward check may take before it answers as for a command it could not check; under the CLI's 4.5 s. */
export const OUTWARD_BUDGET_MS = 4_000;

/** When the session started (`startedAt` of `<claude dir>/sessions/<pid>.json`), to find its own shell snapshot; null when unknown. */
function sessionStart(claudeDir: string, pid: string | undefined): number | null {
  if (!pid || !/^\d{1,10}$/.test(pid)) return null;
  const text = readScript(path.join(claudeDir, 'sessions', `${pid}.json`));
  if (typeof text !== 'string') return null;
  try {
    const startedAt = (JSON.parse(text) as { startedAt?: unknown }).startedAt;
    return typeof startedAt === 'number' && Number.isFinite(startedAt) ? startedAt : null;
  } catch {
    return null;
  }
}

/** `self` is the node and CLI script the hook runs from: the pair the worker's settings name, which the refusal repeats. */
export function outwardHookOutput(
  input: Record<string, unknown>,
  answer: OutwardAnswer,
  env: Record<string, string | undefined>,
  deadline = Date.now() + OUTWARD_BUDGET_MS,
  self?: { node: string; script: string },
  findingsDir?: string,
): string {
  const toolInput = isRecord(input.tool_input) ? input.tool_input : null;
  const command = toolInput?.command;
  // Monitor can open a WebSocket instead of running a command: nothing to check then.
  if (input.tool_name === 'Monitor' && toolInput && command === undefined) return '';
  if (typeof command !== 'string') return outwardOutput('deny', outwardUnchecked(answer));
  const cwd = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : null;
  const claudeDir = claudeConfigDir(env);
  const shell = sessionShell(path.join(claudeDir, 'shell-snapshots'), sessionStart(claudeDir, env.CLAUDE_PID), deadline);
  // Past the deadline the check answers as for a command it could not check; checkCommand checks it as it goes.
  const protect = protectedPlaces(env, self?.script ?? null, { cwd, findingsDir });
  const refs = branchGuard(input, env, claudeDir, deadline);
  const found = checkCommand(command, { cwd, env, readFile: readScript, shell, commit: answer === 'deny', deadline, protect, refs });
  return found === null ? '' : outwardAnswer(found, answer, self && literalCli(self));
}

/**
 * The branch check of a worker's shell hook (src/refGuard.ts): its own branch is read once, at the first command
 * that may move a branch, from Bulbboard's record of the session (with the folder Claude Code names as its own), and
 * the repos Bulbboard knows, which are held whole.
 */
function branchGuard(input: Record<string, unknown>, env: Record<string, string | undefined>, claudeDir: string, deadline: number): NonNullable<ShellContext['refs']> {
  let own: ReturnType<typeof ownBranch> | undefined;
  const ownNow = () => {
    if (own !== undefined) return own;
    const pid = env.CLAUDE_PID && /^\d{1,10}$/.test(env.CLAUDE_PID) ? env.CLAUDE_PID : null;
    const file = pid ? readScript(path.join(claudeDir, 'sessions', `${pid}.json`)) : null;
    let sessionCwd: string | null = null;
    try {
      const parsed: unknown = typeof file === 'string' ? JSON.parse(file) : null;
      if (isRecord(parsed) && typeof parsed.cwd === 'string' && path.isAbsolute(parsed.cwd)) sessionCwd = parsed.cwd;
    } catch {
      // No session file to read: Bulbboard's record decides, or nothing does.
    }
    const job = env.CLAUDE_JOB_DIR ? path.basename(env.CLAUDE_JOB_DIR) : null;
    own = ownBranch({
      kindsFile: path.join(appPaths(env).dir, 'worker-kinds.json'),
      sessionId: typeof input.session_id === 'string' ? input.session_id : null,
      jobId: job && /^[\w-]{1,80}$/.test(job) ? job : null,
      sessionCwd,
    });
    return own;
  };
  return (verb, args, dir) => {
    const targets = refTargets(verb, args);
    if (targets === null) return null;
    if (dir === null) return `git ${verb} on a repo Bulbboard cannot tell (-C of a path only known when it runs, --git-dir or --work-tree): a worker moves no branch but its own`;
    return refDecision(targets, refFacts(dir, ownNow(), deadline, knownRepos(path.join(appPaths(env).dir, KNOWN_REPOS_FILE))));
  };
}

/**
 * The shell files a shell reads before it runs anything: the login shell that starts Bulbboard (the LaunchAgent's and
 * the systemd unit's `-lc`), and the person's next interactive shell (`.zshrc`, `.bashrc`), both outside every session.
 */
const SHELL_FILES = ['.zshenv', '.zprofile', '.zlogin', '.zshrc', '.profile', '.bash_profile', '.bash_login', '.bashrc'];

/**
 * Bulbboard's own files, which a worker changes neither with a shell command (src/outwardCommand.ts) nor with its Edit
 * and Write tools (protectDecision): its data folder (settings, guardrails, token, runtime.json), what starts it at
 * login (the LaunchAgent and systemd folders, and the files the login shell that starts it reads), the Mac app, and the
 * install `script` runs from, but for the install's own worktrees, where workers on Bulbboard itself work; and Claude
 * Code's configuration (claudePlaces).
 */
export function protectedPlaces(env: Record<string, string | undefined>, script: string | null, session: SessionPlaces = {}): ProtectedPlace[] {
  const home = env.HOME || homedir();
  const config = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  const data = "Bulbboard's data folder (its settings, guardrails, token and runtime)";
  const set = envSource(env, 'HOME')?.value;
  const places: ProtectedPlace[] = [
    { path: path.join(home, '.config', CONFIG_DIR), name: data },
    ...(set ? [{ path: expandHomeIn(home, set), name: data }] : []),
    { path: path.join(home, 'Library', 'LaunchAgents'), name: 'the LaunchAgents folder, which starts programs at login' },
    { path: path.join(config, 'systemd', 'user'), name: "systemd's user units, which start programs at login" },
    { path: path.join(config, 'autostart'), name: 'the autostart folder, which starts programs at login' },
    { path: path.join(home, 'Applications', 'Bulbboard.app'), name: 'the Bulbboard app' },
    ...SHELL_FILES.map((file) => ({ path: path.join(home, file), name: `${file}, which a shell outside every session reads` })),
  ];
  if (script && path.isAbsolute(script)) {
    const install = path.resolve(path.dirname(script), '..');
    places.push({ path: install, name: "Bulbboard's install", except: [path.join(install, '.claude', 'worktrees')] });
  }
  return [...places, ...claudePlaces(env, home, session)];
}

/** What the session adds to the protected places: the folder it works in, and the findings folder it may write. */
export interface SessionPlaces {
  /** The hook input's cwd: the working tree around it is held too. */
  cwd?: string | null;
  /** The findings folder (the Findings folder setting), which the bulbboard-park-finding skill writes even inside Claude Code's folder. */
  findingsDir?: string;
}

/**
 * The findings folder a hook command names (--findings), else the Findings folder setting as settings.json in the data
 * folder holds it (read, never written), else its default: a worker started before its hook commands named the folder
 * keeps writing its findings there.
 */
export function hookFindingsDir(env: Record<string, string | undefined>, given: string | undefined): string {
  if (given !== undefined) return given;
  let set: unknown;
  try {
    set = (JSON.parse(readFileSync(appPaths(env).settings, 'utf8')) as Record<string, unknown> | null)?.findingsDir;
  } catch {
    set = undefined;
  }
  return typeof set === 'string' && set.trim() !== '' ? set : DEFAULT_FINDINGS_DIR;
}

/** Why a write to Claude Code's configuration is refused: it reaches every session that starts later. */
const CLAUDE_CONFIG = "Claude Code's configuration folder (settings, CLAUDE.md, memory, skills, plugins and mods), which every later session reads";

/**
 * Claude Code's configuration, which a worker never writes: its whole config folder ($CLAUDE_CONFIG_DIR, and
 * ~/.claude when that differs), its global config file (.claude.json, which holds folder trust), and in the working
 * tree the session is in (and the main checkout of a linked worktree) the settings, skills and plugins Claude Code
 * loads there, with the repo's git folder (its branches, hooks and config). The only exceptions are named: the
 * session's own job tmp folder ($CLAUDE_JOB_DIR/tmp) and the findings folder.
 */
function claudePlaces(env: Record<string, string | undefined>, home: string, session: SessionPlaces): ProtectedPlace[] {
  const configs = [...new Set([claudeConfigDir(env, home), path.join(home, '.claude')].map((d) => path.resolve(d)))];
  const inConfig = (p: string) => configs.some((c) => p.startsWith(`${c}${path.sep}`));
  const job = env.CLAUDE_JOB_DIR && path.isAbsolute(env.CLAUDE_JOB_DIR) ? path.resolve(env.CLAUDE_JOB_DIR) : null;
  const ownJob = job && configs.some((c) => path.dirname(job) === path.join(c, 'jobs')) ? [path.join(job, 'tmp')] : [];
  const findings = session.findingsDir ? expandHomeIn(home, session.findingsDir) : null;
  const except = [...ownJob, ...(findings && path.isAbsolute(findings) && inConfig(path.resolve(findings)) ? [path.resolve(findings)] : [])];
  const places: ProtectedPlace[] = configs.map((dir) => ({ path: dir, name: CLAUDE_CONFIG, except }));
  for (const file of new Set([claudeConfigFile(env, home), path.join(home, '.claude.json')])) {
    places.push({ path: file, name: "Claude Code's global config (.claude.json), which holds folder trust" });
  }
  const trees = new Map<string, GitTree>();
  for (const at of [session.cwd, env.CLAUDE_PROJECT_DIR]) {
    const tree = at && path.isAbsolute(at) ? gitTreeAt(at) : null;
    if (tree) trees.set(tree.top, tree);
  }
  for (const tree of [...trees.values()]) {
    // A linked worktree's main checkout: a mod written there loads in every session the person starts in the repo.
    if (tree.linked && path.basename(tree.common) === '.git' && !trees.has(path.dirname(tree.common))) {
      trees.set(path.dirname(tree.common), { ...tree, top: path.dirname(tree.common), linked: false });
    }
  }
  const commons = new Set<string>();
  for (const tree of trees.values()) {
    const name = `the Claude Code settings, skills, plugins, agents, commands and MCP servers of ${tree.top}, which load in every session there`;
    for (const part of [['.claude', 'skills'], ['.claude', 'plugins'], ['.claude', 'agents'], ['.claude', 'commands'], ['.claude', 'settings.json'], ['.claude', 'settings.local.json'], ['.mcp.json']]) places.push({ path: path.join(tree.top, ...part), name, inTree: true });
    if (tree.linked) places.push({ path: path.join(tree.top, '.git'), name: `the .git file of ${tree.top}, which names its repo`, inTree: true });
    commons.add(tree.common);
  }
  for (const common of commons) places.push({ path: common, name: `the git folder of the repo (${common}: its branches, hooks and config), which only git changes`, inTree: true });
  return places;
}

/**
 * What `anchor --protect` decides for a worker's Edit or Write: the reason it is refused when it writes one of
 * Bulbboard's own files (protectedPlaces), null to let it through to the usual checks.
 */
export function protectDecision(input: Record<string, unknown>, places: readonly ProtectedPlace[]): string | null {
  const toolInput = isRecord(input.tool_input) ? input.tool_input : {};
  const raw = [toolInput.file_path, toolInput.notebook_path].find((v): v is string => typeof v === 'string' && v !== '');
  if (!raw) return null;
  const base = typeof input.cwd === 'string' && path.isAbsolute(input.cwd) ? input.cwd : null;
  if (!path.isAbsolute(raw) && base === null) return null;
  // Joined as text: protectedPlace follows each link before a `..`, as the system does.
  const place = protectedPlace(path.isAbsolute(raw) ? raw : `${base}/${raw}`, places);
  return place === null ? null : refusedReason(`a write to ${place}`);
}

/** The command of a worker's hook on writes: refuses one to Bulbboard's own files, and refuses when it cannot run. */
export function protectHookCommand(node: string, script: string, findingsDir?: string): string {
  const refuse = `{ echo 'Bulbboard could not check this write, so it is refused.' >&2; exit 2; }`;
  return `${quote(node)} ${quote(script)} anchor --protect${findingsArg(findingsDir)} || ${refuse}`;
}

/**
 * What no worker may use, read-only or not: the skill that writes Claude Code mods. A second layer beside the
 * refused writes to Claude Code's folder; it reaches a running worker at its next start or resume.
 */
export const WORKER_DENY = ['Skill(plugin-authoring)'] as const;

/** The --settings a worker of this kind starts and resumes with. */
export function workerSettings(kind: BriefKind, hooks: WorkerHooks): Record<string, unknown> {
  const compact = { matcher: 'compact', hooks: [{ type: 'command', command: briefHookCommand(hooks.node, hooks.script), timeout: HOOK_TIMEOUT_S }] };
  // onFailure "block": a hook that times out or cannot start holds the call; without it a timed-out
  // PreToolUse hook lets the call through (docs/claude-dependencies.md).
  const outward = (answer: OutwardAnswer) => ({
    matcher: SHELL_TOOLS,
    hooks: [{ type: 'command', command: outwardHookCommand(hooks.node, hooks.script, answer, hooks.findingsDir), timeout: HOOK_TIMEOUT_S, onFailure: 'block' }],
  });
  if (kind === 'worker') {
    const protect = { matcher: WRITE_TOOLS, hooks: [{ type: 'command', command: protectHookCommand(hooks.node, hooks.script, hooks.findingsDir), timeout: HOOK_TIMEOUT_S, onFailure: 'block' }] };
    return { permissions: { ask: [...OUTWARD], allow: [SYNC_MAIN_RULE, PUSH_BRANCH_RULE], deny: [...WORKER_DENY] }, hooks: { SessionStart: [compact], PreToolUse: [protect, outward('ask')] } };
  }
  return {
    permissions: { deny: [...READ_ONLY_DENY, ...WORKER_DENY] },
    hooks: {
      SessionStart: [compact],
      PreToolUse: [
        { matcher: WRITE_TOOLS, hooks: [{ type: 'command', command: guardHookCommand(hooks.node, hooks.script, hooks.findingsDir), timeout: HOOK_TIMEOUT_S, onFailure: 'block' }] },
        outward('deny'),
      ],
    },
  };
}

/** What `anchor --worker` prints for a compaction: the brief from the transcript, or nothing. */
export async function briefHookOutput(input: Record<string, unknown>): Promise<string> {
  // A subagent's compaction: the brief is the worker's, not the subagent's.
  if (forSubagent(input)) return '';
  const file = typeof input.transcript_path === 'string' ? input.transcript_path : null;
  const found = file ? await briefInTranscript(file) : null;
  if (!found) return '';
  let brief = found.brief;
  if (brief.length > MAX_HOOK_BRIEF) brief = `${brief.slice(0, MAX_HOOK_BRIEF)}\n[… cut]`;
  const text = `[Bulbboard: the worker brief you were started with, given again after the conversation was compacted. Your task was the first message, before it.]\n${brief}`;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } });
}

/** The real path of `p`, or of its nearest folder that exists with the rest joined on: a link cannot lead a write out. */
async function realish(p: string): Promise<string> {
  const rest: string[] = [];
  let at = path.resolve(p);
  for (;;) {
    try {
      return path.join(await realpath(at), ...rest.reverse());
    } catch {
      const parent = path.dirname(at);
      if (parent === at) return path.resolve(p);
      rest.push(path.basename(at));
      at = parent;
    }
  }
}

/** Whether `inner` is `outer` or inside it. */
const within = (outer: string, inner: string) => {
  const rel = path.relative(outer, inner);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * What `anchor --guard <dir>…` decides for a read-only worker's write: null lets it through to the usual
 * permission check, a string is the reason it is refused. Allowed: the job's tmp dir ($CLAUDE_JOB_DIR/tmp)
 * and the folders named (the findings folder). A write with no path, or a relative one with no cwd, is refused.
 */
export async function guardDecision(input: Record<string, unknown>, allowed: string[], jobDir: string | undefined): Promise<string | null> {
  const toolInput = isRecord(input.tool_input) ? input.tool_input : {};
  const raw = [toolInput.file_path, toolInput.notebook_path].find((v): v is string => typeof v === 'string' && v !== '');
  const refused = 'This is a read-only task: write notes and drafts only in your job tmp dir ($CLAUDE_JOB_DIR/tmp), findings in the findings folder.';
  if (!raw) return refused;
  // `..` is refused, not resolved: path.resolve drops `link/..` by its letters, where the system follows the link first.
  if (raw.split(/[\\/]/).includes('..')) return refused;
  if (!path.isAbsolute(raw) && typeof input.cwd !== 'string') return refused;
  const target = await realish(path.resolve(typeof input.cwd === 'string' ? input.cwd : '/', raw));
  const roots = [...(jobDir ? [path.join(jobDir, 'tmp')] : []), ...allowed].filter((d) => path.isAbsolute(d));
  for (const root of roots) if (within(await realish(root), target)) return null;
  return refused;
}

/** The PreToolUse answer that refuses a write. */
export function guardOutput(reason: string): string {
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
}
