import { type AgentId, DEFAULT_AGENT } from './agentChoice.ts';
import { CLI } from './brand.ts';
import { access } from 'node:fs/promises';
import { CLAUDE_VERSION_CHECK, HELP_RECORDED_VERSION, MIN_CLAUDE_VERSION, compareVersions, olderThanMinimum } from './claudeVersion.ts';
import { ICLOUD_HINT, evictedFiles, evictedText } from './icloud.ts';
import type { PlanLimits } from './limits.ts';
import { type FolderRisk, folderKind, readFolderRisks, readJob } from './macAccess.ts';
import { parseAgents } from './parsers/agents.ts';
import { type Runner, describeFailure } from './run.ts';
import type { WslNotes } from './wsl.ts';
import type { OutlivedWhy } from './outlived.ts';
import type { BackgroundService } from './sources/claude.ts';
import { HOOK_DEADLINE_MS, hasAnchorHook } from './anchorHook.ts';
import { AGENT_VIEW_CHECK, type AgentViewInputs, agentViewOff, agentViewOffMessage } from './agentView.ts';
import { type ModsInputs, type ModsNote, readMods } from './mods.ts';

/**
 * Compares what Bulbboard reads from Claude Code (docs/claude-dependencies.md) with the installed
 * version, so an update that renames a flag or changes an output shows up as a list, not as a
 * dashboard that quietly goes blank.
 */
export interface Check {
  surface: string;
  /** null when it could not be told, for example no usage reading yet. */
  ok: boolean | null;
  detail: string;
  /** What Health says when the check failed, in one short sentence; without it Health says that Claude Code changed something. The detail stays as its tooltip. */
  short?: string;
  /** The heading of docs/health.md that says what to do, when it is not the one for a changed surface. */
  docs?: string;
}

export interface CheckupReport {
  /** The agent the checkup is for: the one chosen in Settings. */
  agent: AgentId;
  version: string | null;
  checkedAt: number;
  checks: Check[];
  /**
   * Repo folders inside a folder macOS protects or iCloud syncs. A warning, not a failed check: it is
   * not something a Claude Code update changed (FOLDER_ADVICE in src/macAccess.ts says why it matters).
   */
  folders?: FolderRisk[];
  /** Under WSL: the idle shutdown, and Bulbboard's files on a Windows drive (src/wsl.ts). Also a warning, not a check. */
  wsl?: WslNotes | null;
  /**
   * Claude Code mods that can switch off the worker guard (src/mods.ts); null when none is installed. A
   * warning, not a failed check: a mod is the user's choice, not something a Claude Code update changed.
   */
  mods?: ModsNote | null;
  /** For whoever runs a clone: the live review-isolation check the checkup does not run (ISOLATION_ADVICE). Shown under Details. */
  isolation?: string;
}

/**
 * The checkup only reads flags and output formats, it does not prove a review session still sees no CLAUDE.md. That
 * proof is a live check the person runs on purpose (scripts/check-review-isolation.ts, docs/review.md); the checkup
 * never starts it.
 */
export const ISOLATION_ADVICE =
  'After a Claude Code update, also run `npm run check:review-isolation` yourself: it starts one small review on haiku and proves it sees no CLAUDE.md, AGENTS.md or memory. It needs CLAUDE_CODE_OAUTH_TOKEN and uses a little plan usage, so the checkup does not run it.';

export interface CheckupInputs {
  /** The agent chosen in Settings; only claude for now, which is also what is left out. */
  agent?: AgentId;
  run: Runner;
  timeoutMs: number;
  limits: PlanLimits | null;
  /** Whether any live session's transcript gave a context reading. null with no live session. */
  transcripts: boolean | null;
  /** Bulbboard's own folder, checked for files iCloud Drive moved to the cloud (src/icloud.ts). */
  installDir?: string;
  /** The repo folders from Settings, checked for where they lie; left out, nothing is checked. */
  roots?: { dirs: string[]; home: string };
  /** Claude Code's job files, checked for the fields sessionView reads; left out, nothing is checked. */
  jobsDir?: string;
  /** Whether Claude Code's background service answered yet: until then `claude agents` waits out its start. */
  service?: BackgroundService;
  /** Where Claude Code may have background sessions turned off; left out, that is not checked. */
  agentView?: AgentViewInputs;
  /** What WSL changes for this machine; null or left out when it is not WSL. */
  wsl?: WslNotes | null;
  /** The orchestrator's anchor hook (src/anchorHook.ts); left out, it is not checked. */
  anchor?: AnchorInputs;
  /** What the terminals need from node-pty (src/ptyCheck.ts); left out, not checked. */
  pty?: { problem: string | null };
  /** The live background sessions that outlived the login (src/outlived.ts), read now; left out, not checked. */
  outlived?: () => Promise<OutlivedInputs>;
  /** Where Claude Code loads mods from (src/mods.ts); left out, not checked. */
  mods?: ModsInputs;
}

export interface AnchorInputs {
  /** The settings the orchestrator is started and resumed with (`--settings`), as Bulbboard builds them now. */
  settings: unknown;
  /** The CLI file the hook runs. */
  script: string;
  /** Builds the anchor once and says how long it took in milliseconds; null when it could not be built. */
  time: () => Promise<number | null>;
  /**
   * Runs a worker's outward check (`anchor --outward ask`) once on `git status`, as Claude Code runs it before
   * every shell command, and says how long it took in milliseconds; null when it failed or did not let the
   * command pass. Left out, it is not checked.
   */
  outward?: () => Promise<number | null>;
}

/** The check on the terminal library: without node-pty no terminal tab opens. */
export const TERMINALS = 'Terminals (node-pty loads, spawn-helper is executable)';

/** The checks on the orchestrator's SessionStart hook: it is in place for every source, and the anchor is ready in time. */
export const ANCHOR_HOOK = `Anchor hook (SessionStart → ${CLI} anchor --hook, passed with --settings)`;
export const ANCHOR_TIME = `Anchor (${CLI} anchor) builds within the hook’s time limit`;
export const OUTWARD_TIME = `Outward check (${CLI} anchor --outward) answers within its time limit`;

async function anchorChecks({ settings, script, time, outward }: AnchorInputs): Promise<Check[]> {
  const found = hasAnchorHook(settings);
  const present = await access(script).then(() => true, () => false);
  const hook: Check = {
    surface: ANCHOR_HOOK,
    ok: found.ok && present,
    detail: !found.ok
      ? `The orchestrator would start without the hook for: ${found.missing.join(', ')}. It would then lose the user's decisions and commands at a compaction.`
      : !present
        ? `${script} is missing: the hook would print nothing and the orchestrator would start without its anchor.`
        : 'In place for compact, startup and resume; only the orchestrator gets it.',
  };
  let ms: number | null = null;
  try {
    ms = await time();
  } catch {
    // Reported below as an anchor that could not be built.
  }
  const limit = `${HOOK_DEADLINE_MS / 1000} s`;
  const speed: Check = {
    surface: ANCHOR_TIME,
    ok: ms === null ? false : ms < HOOK_DEADLINE_MS,
    detail: ms === null ? 'The anchor could not be built from Bulbboard’s records.' : ms < HOOK_DEADLINE_MS ? `Built in ${ms} ms (the hook gives up after ${limit}).` : `Built in ${ms} ms, over the hook’s ${limit}: the orchestrator would start without its anchor.`,
  };
  if (!outward) return [hook, speed];
  let checked: number | null = null;
  try {
    checked = await outward();
  } catch {
    // Reported below as a check that failed.
  }
  const out: Check = {
    surface: OUTWARD_TIME,
    ok: checked !== null && checked < HOOK_DEADLINE_MS,
    detail:
      checked === null
        ? 'The check of a worker’s shell commands failed on git status: every shell command of a worker would be refused back to it, unchecked.'
        : checked < HOOK_DEADLINE_MS
          ? `Answered in ${checked} ms; it runs before every shell command of a worker (past ${limit} the command is refused back to the worker).`
          : `Answered in ${checked} ms, over ${limit}: every shell command of a worker would be refused back to it, unchecked.`,
  };
  return [hook, speed, out];
}

/**
 * The check on the fields of Claude Code's job files that tell a session whose turn is done, with a
 * command it started still running, from a working one (finishedWithBackground in src/state.ts). They
 * are not documented, and the fixture is rebuilt, not recorded: without them such a session shows as
 * working again.
 */
export const JOB_FILES = 'Job files (~/.claude/jobs/<id>/state.json): tempo, inFlight';

async function jobFilesCheck(jobsDir: string, ids: string[] | null): Promise<Check> {
  const check = (ok: boolean | null, detail: string): Check => ({ surface: JOB_FILES, ok, detail });
  if (ids === null) return check(null, 'claude agents could not be read, so no job file was checked.');
  if (ids.length === 0) return check(null, 'No live background session to read a job file from.');
  const lacking: string[] = [];
  let read = 0;
  for (const id of ids) {
    const job = await readJob(jobsDir, id);
    if (!job) continue;
    read++;
    const missing = [...(job.tempo === null ? ['tempo'] : []), ...(job.inFlight === null ? ['inFlight'] : [])];
    if (missing.length) lacking.push(`${id} has no ${missing.join(', ')}`);
  }
  if (read === 0) return check(false, `No readable job file for the live background sessions (${ids.join(', ')}) in ${jobsDir}.`);
  if (lacking.length) {
    return check(false, `${lacking.join('; ')}: a background session whose turn is done while a command it started still runs would show as working.`);
  }
  return check(true, `Read from ${read} job ${read === 1 ? 'file' : 'files'}.`);
}

/**
 * The check that every live background session runs under this login (src/outlived.ts). A session that
 * outlived a logout runs with the old login's Mach bootstrap: `pgrep` and copy and paste fail in it.
 * Not a Claude Code surface: Calls for you does not list it as one (the orchestrator gets its own entry).
 */
export const OUTLIVED_CHECK = 'Background sessions run under this login';

/**
 * What the outlived check is told: the live sessions that outlived the login, with why, and, when the
 * service itself predates the login, its pid and whether the installed claude's `daemon stop` takes
 * `--any` (daemonStopTakesAny in src/outlived.ts; null when it could not be asked).
 */
export interface OutlivedInputs {
  sessions: Array<{ name: string; why: OutlivedWhy }>;
  daemon?: { pid: number | null; stopAny: boolean | null };
}

export function outlivedCheck({ sessions, daemon }: OutlivedInputs): Check {
  if (sessions.length === 0) return { surface: OUTLIVED_CHECK, ok: true, detail: 'Every live background session started under this login.' };
  const names = sessions.map((s) => s.name).join(', ');
  if (sessions.some((s) => s.why === 'daemon-before-login')) {
    const pid = daemon?.pid ?? null;
    // `claude daemon stop --any` where this claude knows --any; else the old service's pid, as on 2026-11-15.
    const step =
      daemon?.stopAny === true
        ? 'Run claude daemon stop --any --keep-workers in a terminal'
        : pid !== null
          ? `Run kill ${pid} in a terminal`
          : 'claude daemon status shows its pid; run kill <pid> in a terminal';
    return {
      surface: OUTLIVED_CHECK,
      ok: false,
      short: 'The background service started before you logged in again.',
      docs: 'old-login',
      detail:
        `Claude Code's background service${pid !== null ? ` (process ${pid})` : ''} started before you logged in again, so ${names} and every session it starts run without this login: pgrep and copy and paste fail in them. ` +
        `${step}: the background sessions keep running. Then restart each one on the page (Restart on its line): the next session list starts a new service under this login, and Restart starts each session again under it, same conversation.`,
    };
  }
  return {
    surface: OUTLIVED_CHECK,
    ok: false,
    short: `${sessions.length === 1 ? 'A session' : 'Sessions'} started before you logged in again.`,
    docs: 'old-login',
    detail: `${names} started before you logged in again and still ${sessions.length === 1 ? 'runs' : 'run'} with the old login: pgrep and copy and paste fail in ${sessions.length === 1 ? 'it' : 'them'}. Restart, on ${sessions.length === 1 ? 'its' : 'each'} line, starts it again under this login, same conversation.`,
  };
}

/** The check on Bulbboard's own folder. It is not a Claude Code surface, so the page shows it apart. */
export const OWN_FILES = "Bulbboard's own files";

const COMMANDS = ['agents', 'attach', 'logs', 'stop', 'rm', 'mcp'];

export async function runCheckup({ agent = DEFAULT_AGENT, run, timeoutMs, limits, transcripts, installDir, roots, jobsDir, service, agentView, wsl, anchor, pty, outlived, mods }: CheckupInputs): Promise<CheckupReport> {
  const checks: Check[] = [];
  const claude = (args: string[], limitMs = timeoutMs) => run('claude', args, { timeoutMs: limitMs });

  const version = await claude(['--version']);
  const v = /\d+\.\d+\.\d+/.exec(version.stdout)?.[0] ?? null;
  checks.push({ surface: 'claude --version', ok: v !== null, detail: v ?? describeFailure('claude --version', version, timeoutMs) });

  // Flags and commands are not read from `claude --help`: run without a terminal it can be taken as a prompt
  // and start model turns (src/claudeVersion.ts, HELP_RECORDED_VERSION). They come from the version instead.
  const covered = v !== null && compareVersions(v, MIN_CLAUDE_VERSION) >= 0 && compareVersions(v, HELP_RECORDED_VERSION) <= 0;
  const fromHelp = (what: string): { ok: boolean | null; detail: string } =>
    covered
      ? { ok: true, detail: `${what} listed in claude --help of ${HELP_RECORDED_VERSION}, recorded: the checkup does not run --help.` }
      : {
          ok: null,
          detail:
            v === null
              ? 'claude gave no version, so the recorded claude --help could not be matched.'
              : compareVersions(v, HELP_RECORDED_VERSION) > 0
                ? `Claude Code ${v} is newer than ${HELP_RECORDED_VERSION}, the version whose claude --help was recorded, so these were not compared. Nothing is known to have changed; the other checks cover what Bulbboard reads. To compare, run claude --help in a terminal (the checkup does not: without a terminal it can start a model turn).`
                : `Claude Code ${v} is older than ${MIN_CLAUDE_VERSION}, the oldest version whose claude --help was recorded, so these were not compared. To compare, run claude --help in a terminal (the checkup does not: without a terminal it can start a model turn).`,
        };
  checks.push({ surface: 'Flags: --bg, --resume, --name, --model, --effort', ...fromHelp('All') });
  checks.push({ surface: `Commands: ${COMMANDS.join(', ')}`, ...fromHelp('All') });

  const off = agentView ? await agentViewOff(agentView) : null;
  if (agentView) {
    checks.push({
      surface: AGENT_VIEW_CHECK,
      ok: !off,
      detail: off ? agentViewOffMessage(off) : 'On: neither disableAgentView nor CLAUDE_CODE_DISABLE_AGENT_VIEW turns them off.',
    });
  }
  /** Live background sessions by id, null when claude agents could not be read. */
  let liveBackground: string[] | null = null;
  // With background sessions off, claude agents is off too: not run, and not counted as a changed surface.
  const agentsLimitMs = service?.limit(timeoutMs) ?? timeoutMs;
  const agents = off ? null : await claude(['agents', '--json', '--all'], agentsLimitMs);
  if (agents) service?.seen(agents.code === 0);
  if (!agents) {
    checks.push({ surface: 'claude agents --json --all', ok: null, detail: 'Not run: background sessions are turned off in Claude Code.' });
  } else if (agents.code !== 0) {
    checks.push({ surface: 'claude agents --json --all', ok: false, detail: describeFailure('claude agents', agents, agentsLimitMs) });
  } else {
    try {
      const raw = JSON.parse(agents.stdout) as Array<Record<string, unknown>>;
      const parsed = parseAgents(agents.stdout);
      liveBackground = parsed.sessions.filter((s) => s.kind === 'background' && s.live && s.id !== null).map((s) => s.id!);
      const background = raw.filter((s) => s.kind === 'background');
      const missing = [
        ...(parsed.skipped > 0 ? [`${parsed.skipped} entries without sessionId or cwd`] : []),
        ...(background.some((s) => typeof s.id !== 'string') ? ['background id'] : []),
        ...(raw.some((s) => typeof s.status !== 'string' && typeof s.state !== 'string') ? ['status or state'] : []),
      ];
      checks.push({
        surface: 'claude agents --json --all',
        ok: missing.length === 0,
        detail: missing.length ? `Changed: ${missing.join(', ')}` : `${parsed.sessions.length} sessions read with every field Bulbboard uses.`,
      });
    } catch (err) {
      checks.push({ surface: 'claude agents --json --all', ok: false, detail: `Not readable: ${(err as Error).message}` });
    }
  }
  if (jobsDir) checks.push(await jobFilesCheck(jobsDir, liveBackground));
  if (outlived) checks.push(outlivedCheck(await outlived()));

  checks.push({
    surface: 'Status line input (rate_limits)',
    ok: limits?.readAt ? limits.fiveHour !== null || limits.sevenDay !== null : null,
    detail: !limits?.readAt
      ? 'No usage reading yet. It needs Bulbboard’s status line and a session that has replied.'
      : limits.weeklyOnly
        ? 'Usage readings arrive: this plan has no 5-hour limit, only the weekly one.'
        : limits.fiveHour || limits.sevenDay
        ? 'Usage readings arrive.'
        : 'Readings arrive without rate_limits: this plan may not report them, or the field moved.',
  });
  checks.push({
    surface: 'Transcripts (~/.claude/projects/…/<session>.jsonl)',
    ok: transcripts,
    detail:
      transcripts === null
        ? 'No live session to read a transcript from.'
        : transcripts
          ? 'Model, effort and context size read from the latest reply.'
          : 'No live session’s transcript gave a reading: the folder layout or the reply format may have changed.',
  });

  checks.push({
    surface: 'Review sandbox: --safe-mode, --restricted, --strict-mcp-config, --permission-mode dontAsk, --tools, --settings',
    ...fromHelp('All'),
  });

  const tooOld = olderThanMinimum(v);
  checks.push({
    surface: CLAUDE_VERSION_CHECK,
    ok: tooOld === null ? null : !tooOld,
    detail:
      tooOld === null
        ? 'claude gave no version to compare.'
        : tooOld
          ? `${v} is older than ${MIN_CLAUDE_VERSION}, the oldest Bulbboard is checked against. Some of what it reads may be missing or wrong. Update with: claude update`
          : `${v} is ${MIN_CLAUDE_VERSION} or newer.`,
  });

  if (installDir) {
    const evicted = await evictedFiles(installDir, run, timeoutMs);
    checks.push({
      surface: OWN_FILES,
      ok: evicted === null ? null : evicted.count === 0,
      detail:
        evicted === null
          ? `Could not check ${installDir} for files iCloud Drive moved to the cloud.`
          : evicted.count === 0
            ? 'All on this Mac.'
            : `${evictedText(installDir, evicted)} ${ICLOUD_HINT}`,
    });
  }

  if (pty) checks.push({ surface: TERMINALS, ok: pty.problem === null, detail: pty.problem ?? 'node-pty loads and its spawn-helper can run.' });

  if (anchor) checks.push(...(await anchorChecks(anchor)));

  const folders = roots
    ? (await readFolderRisks(roots.dirs, roots.home, (command, args) => run(command, args, { timeoutMs }))).filter((r) => folderKind(r) !== 'plain')
    : [];
  return { agent, version: v, checkedAt: Date.now(), checks, folders, wsl: wsl ?? null, mods: mods ? await readMods(mods) : null, isolation: ISOLATION_ADVICE };
}
