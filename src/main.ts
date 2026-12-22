import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { access, readFile, realpath, rm } from 'node:fs/promises';
import { availableParallelism, cpus, freemem, homedir, loadavg, totalmem } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ActionContext } from './actions/context.ts';
import { type AgentViewInputs, managedSettingsDir } from './agentView.ts';
import { actionTable } from './actions/index.ts';
import { MachineWatch, assess } from './capacity.ts';
import { appDirChoice, CLI, cliFile, ENV_PREFIX, envVar } from './brand.ts';
import { installInfo, sessionPair } from './installKind.ts';
import { literalCli } from './workerBrief.ts';
import { type CheckupReport, runCheckup } from './checkup.ts';
import { SessionCleanup } from './cleanup.ts';
import { limitsOf } from './sessionArchive.ts';
import { LeftoverReaper, readEnvs } from './leftovers.ts';
import { type ActionResult, SessionControl } from './control.ts';
import { FindingsReader } from './findings.ts';
import { type GuideFile, findingsAnswered, isFirstStart, readGuide, writeGuide } from './guide.ts';
import { type ForeignFindings, findingsOffer as offerFindings, ownFindingsDir } from './install.ts';
import { Handoff } from './handoff.ts';
import { Redactions } from './scrub.ts';
import { HiddenRepos } from './hidden.ts';
import { HiddenAgentNames } from './hiddenAgents.ts';
import { installedClaudeVersion, warnIfClaudeOld } from './claudeVersion.ts';
import { warnIfEvicted } from './icloud.ts';
import { checkPty } from './ptyCheck.ts';
import { KeepAwake, keepAwakeMode, keepsAwake } from './keepAwake.ts';
import { forgetOpenFile, openPage, shouldOpen, bulbboardAnswers, whenAlreadyRunning } from './launch.ts';
import { anchorHookSettings, sessionSettingsFor } from './anchorHook.ts';
import { briefIn, resumeSettings, transcriptBrief, transcriptOf, workerSettings } from './workerSettings.ts';
import { type WorkerKind, WorkerKinds } from './workerKinds.ts';
import { KNOWN_REPOS_FILE } from './refGuard.ts';
import { ConfigWatch, configPassedTile, configSeenTile, configTile, resumeHold, startHold } from './configWatch.ts';
import { type BriefingDeps, anchorFor, writeHandoffNote } from './briefing.ts';
import { DecisionStore, AGED_SHOWN_MS, MAX_ACTIVE as MAX_DECISIONS, MAX_PINNED, RECENT_KEPT, WAITING_KEPT } from './decisions.ts';
import { TypedLedger } from './quoteCheck.ts';
import { GuardrailStore, GuardrailStoreError, MAX_AUTO_PER_DAY, MAX_GLOBAL } from './guardrails.ts';
import { StoreFileError } from './storeFile.ts';
import { AccessWatch, JobFiles, readJob } from './macAccess.ts';
import { TrustWatch, claudeConfigFile } from './trust.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import { HandledStops, LimitContinue } from './limitContinue.ts';
import { type LimitEnd, type PauseState, type WindowPercents, PauseNotices, pauseState, readLimits, readSessionLimits } from './limits.ts';
import { ActivityWatch, DeclinedNote, type Notice, appStateChanged, isTestHome, NOTICE_LOG, type NotifyLevel, testHomeDeps, watchedOf } from './notify.ts';
import { assignSessions, isInside } from './model.ts';
import { ORCHESTRATOR_NAME, type Brief, findOrchestrator, isOrchestratorSession, orchestratorStart, prepareWorkspace } from './orchestrator.ts';
import { CORE_COMMANDS, createHooks } from './hooks.ts';
import { createModuleStore } from './modules.ts';
import { createCallLog, createProxy } from './moduleProxy.ts';
import { createModuleServer } from './moduleServer.ts';
import { appPathsIn } from './paths.ts';
import { machineDeps, platformFor } from './platform/index.ts';
import { safeGitEnv } from './gitSafe.ts';
import { lookUp, lookUpTrees, peerDeps, processName } from './platform/peerProcess.ts';
import { PersonGate } from './personOnly.ts';
import { PROOF_LIMIT_MS, SessionProof } from './sessionProof.ts';
import { wslNotes } from './wsl.ts';
import { spawnPty } from './pty.ts';
import { type Session, workedIn } from './parsers/agents.ts';
import { mapLimit, run, spawnDaemon, stopAll } from './run.ts';
import { createServer, staticFiles } from './server.ts';
import { readSteps } from './sessionSteps.ts';
import { SettingsStore, autoRestartOn, updateChecksOn } from './settings.ts';
import { type SetupReport, readSetup, setupIntervalMs } from './setup.ts';
import { BackgroundService, claudeProblem, fetchMcp, fetchSessions } from './sources/claude.ts';
import { PackageChecker, ownNpmConfigFiles, ownNpmRegistry, removeLivePrivateNpmConfigs, removeStalePrivateNpmConfigs } from './sources/packages.ts';
import { Demand, Poller } from './sources/poller.ts';
import { type Repo, RepoScanner } from './sources/repos.ts';
import {
  type SessionView,
  type SessionsResult,
  apiArriving,
  apiQueued,
  apiSession,
  type DashboardState,
  buildState,
  finishedWithBackground,
  jobFileMatters,
  leftRunningWords,
  sessionView,
  staleBuild,
} from './state.ts';
import { loadResume } from './resume.ts';
import { type ReviewDefaults, type ReviewRecord, readReviews, resumeInSandbox, reviewRoots, writeRecord } from './review.ts';
import { listSources, matrixReader, readAgentMatrix } from './agentMatrix.ts';
import { agentArchiveDir, agentRemover } from './agentRemoval.ts';
import { catalogView, loadCatalog } from './reviewers.ts';
import { appNotificationsTile, lawSandboxTile } from './healthTile.ts';
import { readOrigin } from './pushBranch.ts';
import { ghAdvice, ghTile } from './ghReady.ts';
import { SandboxProof, runLawCheck } from './lawProof.ts';
import { advanceLaw } from './lawResearch.ts';
import { settleReviews } from './reviewSettle.ts';
import { Starters } from './starters.ts';
import { IdeaStore } from './ideas.ts';
import { TaskStore, sessionIdsOf, taskOfSession } from './tasks.ts';
import { WorkerAsks } from './workerAsks.ts';
import { inRunFolder, releaseRunning, restartBlockers } from './restartBlockers.ts';
import { alive, heavyRunsNow } from './heavyRun.ts';
import { heavyRunDir } from './heavyRunCli.ts';
import { StartQueue } from './startQueue.ts';
import { keepPrivate, writeAtomically } from './store.ts';
import { type TabRecovery, TabStore, reattachTabs } from './tabs.ts';
import { TerminalManager } from './terminals.ts';
import { TIMING } from './timing.ts';
import { loadToken, rotateToken } from './token.ts';
import { TokenLedger } from './tokens.ts';
import type { WorkerReport } from './outcome.ts';
import { attachUsage } from './tokenUse.ts';
import { NO_READING, TranscriptReader } from './transcripts.ts';
import { NO_WORK } from './parsers/work.ts';
import { branchOf } from './worktreeBranch.ts';
import { branchElsewhere, gitTreeAt, localBranches, originHead } from './gitTree.ts';
import { type OwnProcessDeps, type ProcessSnapshot, daemonStopTakesAny, leftBehind, outlivedBy, ownProcesses, readSnapshot, sessionOfPid } from './outlived.ts';
import { WhereStopped, WorktreeStatus } from './whereStopped.ts';
import { FrozenPage, UPDATE_RECORD, Updater, onBuildChecked, readVersion, releaseBaseOf } from './updates.ts';
import { menuBarView, quitQuestion } from './menubar.ts';
import { xtermModuleDirs } from './modulesDir.ts';
import { BuildWatch } from './build.ts';
import { INBOX_PATH, type NotificationsSeen, seenAfter } from './appChannel.ts';
import { AppWatch } from './macApp.ts';
import { childEnv } from './sessionEnv.ts';
import { clearWait, readWaits } from './waits.ts';
import { type AutoMergeDeps, disableAll, disabledWords } from './autoMerge.ts';
import { LOG_CAP_BYTES, LOG_CHECK_MS, describeReason, installCrashHandlers, keepLogTrimmed, log, trimLog } from './log.ts';

// A rejection or an exception nothing caught ends the server with its reason and a time in server.log.
installCrashHandlers();

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The CLI file the orchestrator's SessionStart hook runs, and the settings that carry the hook (src/anchorHook.ts). */
// Stable paths (src/installKind.ts), not process.execPath and the running root: Homebrew's Cellar of this version goes at the next upgrade.
const install = installInfo({ root: projectRoot });
const { node: cliNode, script: cliScript } = sessionPair(install, { node: process.execPath, script: cliFile(projectRoot) });
const orchestratorSettings = () => anchorHookSettings(cliNode, cliScript);
const home = homedir();
/**
 * The data folder, chosen once (src/brand.ts): every path below and Health go by this one choice, so a
 * folder that appears while the server runs (a migration) cannot make them differ.
 */
const dataDir = appDirChoice();
const paths = appPathsIn(dataDir.dir);
// Before anything else is said: a server.log over its cap is kept aside as server.log.1 and starts again (src/log.ts).
const trimmedLog = await trimLog(path.join(paths.dir, 'server.log'));
if (trimmedLog !== null) log('server', `server.log was ${trimmedLog} bytes, over the ${LOG_CAP_BYTES} it may have: kept as server.log.1, and this is a new one.`);
// A server that runs for weeks looks again (the timer does not keep the process alive).
keepLogTrimmed(path.join(paths.dir, 'server.log'), LOG_CHECK_MS, (size) => log('server', `server.log was ${size} bytes, over the ${LOG_CAP_BYTES} it may have: kept as server.log.1, and this is a new one.`));
/** The law-research sandbox on the installed Claude Code: proved once by itself on each new version, before its first round. */
const lawSandbox = new SandboxProof({ file: paths.lawProof, version: () => installedClaudeVersion(run), check: () => runLawCheck({ run }) });
/** Opening the page, notifications and start at login on this operating system (src/platform/). */
// A server the tests started (isTestHome) shows no notice: its notices go to notifications.log in its data folder.
const platform = platformFor(process.platform, isTestHome() ? testHomeDeps(paths.dir) : {});
if (isTestHome()) console.log(`Running as a test home: notices are written to ${path.join(paths.dir, NOTICE_LOG)} and shown nowhere.`);
const exists = (file: string) => access(file).then(() => true, () => false);
/**
 * A first start: the page has never been through the setup guide (no guide.json), so it opens the guide by
 * itself and the tour follows. Decided by guide.json alone: `bulbboard setup` writes settings.json before
 * the server's first start, and the guide and the tour must still come first then.
 */
let guide: GuideFile = await readGuide(paths.guide);
const firstStart = isFirstStart(guide);
/** The setup guide opens by itself: a first start, until it was finished or skipped. */
const guideAuto = (): boolean => firstStart && guide.status === null;
const settings = await SettingsStore.load(paths.settings);
/**
 * The guide's adopt/own question (src/install.ts findingsOffer), decided before anything reads the settings and kept
 * until the guide holds an answer. Until then Bulbboard reads a folder of its own (own, the default), so the Inbox
 * never shows files it did not create, and guide.json says the question is pending, so a restart still asks. Both
 * are in Bulbboard's own folder: nothing outside it changes before the person's click.
 */
let findingsOffer: ForeignFindings | null = await offerFindings({
  home,
  env: process.env,
  savedFindingsDir: settings.report().sources.findingsDir === 'default' ? undefined : settings.get('findingsDir'),
  guide,
});
if (findingsOffer && guide.findings === null) {
  if (settings.report().sources.findingsDir === 'default') await settings.update({ findingsDir: ownFindingsDir(home, process.env) });
  guide = await writeGuide(paths.guide, { findings: 'pending' });
}
let token = await loadToken(paths.token);
// The token and the logs rely on these modes; a folder made earlier, or a log launchd made, may be looser.
await keepPrivate(paths.dir, ['token', 'server.log', 'server.log.1', 'app-server.log', 'auto-merge.jsonl']);
// A login item an older version wrote shows under its shell's name in macOS (src/platform/darwin.ts).
await platform.startAtLogin?.upgrade?.().catch((err) => console.error('Could not update the login item:', err));
const port = settings.get('port');
for (const problem of settings.report().problems) console.warn(problem);

/** The CLI as `'<node>' '<script>'`, absolute and quoted for a shell, so the orchestrator and the workers need nothing on PATH. */
const cli = literalCli({ node: cliNode, script: cliScript });
const brief = (): Brief => ({
  operator: settings.operator(),
  roots: settings.roots(),
  findingsDir: settings.findingsDir(),
  maxBackground: settings.get('maxBackground'),
  cli,
  deliveryFlow: settings.get('deliveryFlow'),
  autoMerge: settings.get('autoMerge') === 'on',
  language: settings.get('preferredLanguage'),
  continueAfterLimit: settings.get('continueAfterLimit') === 'on',
  adaptToMac: settings.get('adaptToMac') === 'on',
  sections: hooks.briefSections({ operator: settings.operator(), cli }),
});

const hiddenRepos = await HiddenRepos.load(paths.hidden);
const hiddenAgentNames = await HiddenAgentNames.load(paths.hiddenAgents);
const starters = await Starters.load(paths.starters);
const packages = new PackageChecker({
  run,
  cacheFile: path.join(paths.cache, 'packages.json'),
  ...TIMING.packages,
  ignore: (repoPath) => hiddenRepos.has(repoPath),
  // The registry your own npm uses outside any repo (a private one included), found once per start; a repo's .npmrc has no say.
  registry: () => ownNpmRegistry(run, home),
  // Your own npm config files, a ${NAME} in them written out from the server's environment in a private copy per check.
  configFiles: () => ownNpmConfigFiles(run, home),
});
await packages.load();
// Private npm config copies a killed server left behind; a minute past the timeout, so another server's check is never hit.
await removeStalePrivateNpmConfigs(TIMING.packages.timeoutMs + 60_000);

/** Built-in reviewer roles, presets and the seat protocol ship with Bulbboard; yours are in paths.reviewers. */
const builtInReviewers = path.join(projectRoot, 'reviewers');
const reviewCatalog = () => loadCatalog(builtInReviewers, paths.reviewers);
const reviewDefaults = (): ReviewDefaults => ({
  seats: settings.get('reviewSeats'),
  preset: settings.get('reviewPreset'),
  depth: settings.get('reviewDepth'),
  model: settings.get('reviewModel'),
  mergeModel: settings.get('reviewMergeModel'),
  context: settings.get('reviewContext'),
  // One language setting: reviews are written in the Preferred language (src/language.ts), as sessions are.
  lang: settings.get('preferredLanguage').tag,
});

/** Claude Code's own folder ($CLAUDE_CONFIG_DIR, else ~/.claude): daemon.lock, sessions/<pid>.json (src/outlived.ts). */
const claudeDir = claudeConfigDir(process.env, home);
/** Claude Code's transcripts, one folder per working folder. */
const projectsDir = path.join(claudeDir, 'projects');
const transcripts = new TranscriptReader(projectsDir);
/**
 * Claude Code's job files, <config>/jobs/<id>/state.json (src/macAccess.ts): "not a stable interface",
 * so read only for what `claude agents --json` lacks (docs/claude-dependencies.md).
 */
const jobsDir = path.join(claudeDir, 'jobs');
/** The job files read for the session list, each parsed again only when it changed (JobFiles). */
const jobFiles = new JobFiles(jobsDir);
/** Whether Claude Code's background service answered yet; until then claude agents and --bg wait out its start. */
const claudeService = new BackgroundService();
/** Where Claude Code may have background sessions turned off (src/agentView.ts): read on every sessions read. */
const agentView: AgentViewInputs = { home, env: process.env, managedDir: managedSettingsDir() };
/** The steps Claude Code keeps per working session, ~/.claude/tasks/<session id>/ (src/sessionSteps.ts): read, never written. */
const stepsDir = path.join(claudeDir, 'tasks');
const tokenLedger = new TokenLedger(projectsDir);
const redactions = await Redactions.load(paths.redactions);
/** The line "where it stopped" next to a worker that stopped (src/whereStopped.ts). */
const whereStopped = new WhereStopped(new WorktreeStatus(run), (where, hits) => redactions.record(where, hits));
const guardrails = await GuardrailStore.load(paths.guardrails, paths.guardrailsMarkdown, undefined, (where, hits) => redactions.record(where, hits)).catch((err: unknown) => {
  // A guardrails file that cannot be read stays as it is: no server starts over it to write the Markdown that sessions import.
  if (!(err instanceof GuardrailStoreError)) throw err;
  console.error(err.message);
  process.exit(1);
});
/** A tasks, decisions or ideas file that cannot be read stays as it is: no server starts over it to save an empty list in its place. */
const refuseBrokenStore = (err: unknown): never => {
  if (!(err instanceof StoreFileError)) throw err;
  console.error(err.message);
  process.exit(1);
};
const decisions = await DecisionStore.load(paths.decisions, {
  onScrub: (where, hits) => redactions.record(where, hits),
  log: (line) => console.error(`${new Date().toISOString()} [decisions] ${line}`),
}).catch(refuseBrokenStore);
/** What Bulbboard typed into the orchestrator: a decision's quote never confirms from it (src/quoteCheck.ts). */
const typedLedger = await TypedLedger.load(paths.typedIntoOrchestrator, { log: (line) => console.error(`${new Date().toISOString()} [decisions] ${line}`) });
const tasks = await TaskStore.load(paths.worklist, { onScrub: (where, hits) => redactions.record(where, hits) }).catch(refuseBrokenStore);
const ideas = await IdeaStore.load(paths.ideas, { onScrub: (where, hits) => redactions.record(where, hits) }).catch(refuseBrokenStore);

/** Where a review's transcripts are: its result counts only when its own session wrote it (src/reviewAuthor.ts). */
const reviewAuthorship = { projectsDir };

/** The report each session's last turn ended with, by session id, as the last sessions read found it. */
const workerReports = new Map<string, WorkerReport>();

async function readSessions(): Promise<SessionsResult> {
  const result = await fetchSessions(run, TIMING.timeout.claudeMs, { service: claudeService, agentView });
  transcripts.keepOnly(new Set(result.sessions.map((s) => s.sessionId)));
  for (const id of [...workerReports.keys()]) if (!result.sessions.some((s) => s.sessionId === id)) workerReports.delete(id);
  // A note outlives its session only until the session is no longer live.
  const waits = await readWaits(paths.waits);
  const live = new Set(result.sessions.filter((s) => s.live).map((s) => s.sessionId));
  for (const id of [...waits.keys()]) {
    if (live.has(id)) continue;
    await clearWait(paths.waits, id);
    waits.delete(id);
  }
  // Read once per list, and only while a background session runs: which of them outlived the login.
  const procs = result.sessions.some((s) => s.kind === 'background' && s.live) ? await processSnapshot() : null;
  const read = await mapLimit(result.sessions, 8, async (listed): Promise<SessionView> => {
    const transcript = await transcripts.read(listed.sessionId, listed.cwd).catch(() => NO_READING);
    // A stopped session started with -w is listed in the folder it was started from; it worked in its worktree.
    const s = { ...listed, cwd: workedIn(listed, transcript.cwd ?? null) };
    // Subagents and background shells, for live sessions only: a stopped one runs nothing, whatever its files say.
    const work = s.live ? await transcripts.work(s.sessionId, s.cwd).catch(() => NO_WORK) : NO_WORK;
    const branch = s.live ? await branchOf(s.cwd).catch(() => null) : null;
    if (s.live && s.kind === 'background') pinWorkerBranch(s);
    const job = jobFileMatters(s) ? await jobFiles.read(s.id!) : null;
    const steps = s.live ? await readSteps(stepsDir, s.sessionId).catch(() => null) : null;
    // What the session's last turn ended with, for the task it works on (tasks.recordReports); gone when the turn has no report.
    if (transcript.report) workerReports.set(s.sessionId, transcript.report);
    else workerReports.delete(s.sessionId);
    const view = sessionView(s, transcript, waits.get(s.sessionId) ?? null, job, await turnEndedAtLimit(s, transcript.context?.at ?? null), steps);
    const where = await whereStopped.line({ kind: s.kind, cwd: s.cwd, activity: view.activity, asked: view.asked, orchestrator: isOrchestrator(s) }, transcript).catch(() => null);
    const outlived = procs && s.kind === 'background' && s.live ? outlivedBy(s, procs.procs, procs.daemonPid, procs.loginAt) : null;
    return { ...view, ...(where ? { where } : {}), ...(outlived ? { outlived } : {}), ...(branch ? { branch } : {}), ...(work.agents.length > 0 || work.shells.length > 0 ? { work } : {}) };
  });
  // Whom each session that waits at its input field waits on: the orchestrator (a task's worker) or the person.
  const sessions = read.map((s) => {
    const askedTo = workerAsks.route(s, read);
    return askedTo ? { ...s, askedTo, passedQuestion: workerAsks.passedOn(s), keepsAwake: keepsAwake({ ...s, askedTo }) } : s;
  });
  whereStopped.keepOnly(new Set(result.sessions.map((s) => s.cwd)));
  jobFiles.keepOnly(new Set(result.sessions.flatMap((s) => (s.id ? [s.id] : []))));
  return { ...result, sessions };
}

/**
 * Keeps a worker's own branch: the branch of the linked worktree the server first sees it work in (src/workerKinds.ts),
 * which the worker's shell hook holds every other branch against (src/refGuard.ts).
 */
function pinWorkerBranch(s: { id: string | null; sessionId: string; cwd: string }): void {
  const tree = gitTreeAt(s.cwd);
  // A branch checked out in another worktree too is someone else's as well: not kept as this worker's own.
  if (!tree?.linked || !tree.branch || branchElsewhere(tree)) return;
  workerKinds
    .pinBranch({ id: s.id, sessionId: s.sessionId }, { branch: tree.branch, common: tree.common }, originHead(tree.common), () => localBranches(tree.common))
    .catch((err) => console.error(`${new Date().toISOString()} [workers] Could not keep the branch of ${s.id ?? s.sessionId}: ${err instanceof Error ? err.message : String(err)}`));
}

/** The kind a start begins a session as: a worker or a read-only one by its brief, else none. */
function startKind(input: { prompt: string | null; brief?: string }): WorkerKind {
  return input.prompt && input.brief ? (briefIn(input.brief)?.kind ?? 'none') : 'none';
}

/** What known-repos.json holds now, so it is written only when the repo list changes what it holds. */
let knownWritten: string | null = null;

/**
 * Keeps the common git folders of the repos Bulbboard knows in known-repos.json, where a worker's shell hook reads which
 * repos it holds every branch of (src/refGuard.ts).
 */
function keepKnownRepos(list: readonly { path: string }[]): void {
  const commons = [...new Set(list.map((r) => gitTreeAt(r.path)?.common).filter((c): c is string => typeof c === 'string'))].sort();
  const text = `${JSON.stringify(commons, null, 1)}\n`;
  if (text === knownWritten) return;
  knownWritten = text;
  writeAtomically(path.join(paths.dir, KNOWN_REPOS_FILE), text).catch((err) => {
    knownWritten = null;
    console.error(`${new Date().toISOString()} [workers] Could not keep the known repos: ${err instanceof Error ? err.message : String(err)}`);
  });
}

/**
 * The process table, live daemon and console login (src/outlived.ts). macOS only: a session outlives a
 * login there with a dead Mach bootstrap; elsewhere nothing is read and no session is flagged.
 */
async function processSnapshot(): Promise<ProcessSnapshot | null> {
  if (process.platform !== 'darwin') return null;
  return readSnapshot(run, claudeDir, TIMING.timeout.claudeMs).catch(() => null);
}

/** What a restart reads to decide which pids it may end (ownProcesses and leftBehind in src/outlived.ts). */
const ownProcessDeps: OwnProcessDeps = {
  snapshot: processSnapshot,
  sessionFile: (pid) => sessionOfPid(claudeDir, pid),
  uid: process.getuid?.() ?? -1,
  selfPid: process.pid,
};

/**
 * The full plan window the live orchestrator's last turn ended in, from its own status line reading,
 * while it still counts (LimitContinue.turnAtLimit): until the window resets, then until its "continue".
 * Only the orchestrator: a worker is at the limit when Claude Code stopped it there. sessionView keeps it
 * only when the session is idle.
 */
async function turnEndedAtLimit(s: Session, endedAt: number | null): Promise<LimitEnd | null> {
  if (!isOrchestrator(s) || endedAt === null) return null;
  const reading = await readSessionLimits(paths.limits, s.sessionId).catch(() => null);
  return limitContinue.turnAtLimit(s, reading, endedAt, pauseLines(), settings.get('continueAfterLimit') === 'on');
}

/** The pause line of each plan window, from the two settings. */
const pauseLines = (): WindowPercents => ({ fiveHour: settings.get('pauseAtFiveHour'), sevenDay: settings.get('pauseAtWeek') });

/** The repo a folder belongs to, by name. */
function repoNameFor(cwd: string): string | null {
  return (
    repos()
      .filter((r) => cwd === r.path || cwd.startsWith(`${r.path}/`))
      .sort((a, b) => b.path.length - a.path.length)[0]?.name ?? null
  );
}

/** Waits for `work`, but no longer than `ms`. */
async function waitAtMost(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, ms)))]);
  clearTimeout(timer);
}

/** Whether a page (or the CLI) asked for the state lately; the pollers of what only the page shows stand still without. */
const demand = new Demand(TIMING.idleAfterMs);
/**
 * The places modules plug into on the server (src/hooks.ts): action groups, pollers, state, Needs-you
 * and brief sections.
 */
const hooks = createHooks({ reserved: CORE_COMMANDS, demand });
const repoScanner = new RepoScanner({ run, timeoutMs: TIMING.timeout.gitMs });
const findingsReader = new FindingsReader((where, hits) => redactions.record(where, hits));

/** Repos with a live session now, as the page places them: their git status is read on every scan. */
function reposWithSessions(): Set<string> {
  const live = (sessions() ?? []).filter((s) => s.live);
  const { byRepo } = assignSessions(repos().map((r) => r.path), live, settings.roots());
  return new Set([...byRepo].filter(([, list]) => list.length > 0).map(([repoPath]) => repoPath));
}

/** The Mac's load, memory and busy apps, for Adapt to the Mac (src/capacity.ts). */
const machineWatch = new MachineWatch({
  run,
  timeoutMs: TIMING.timeout.gitMs,
  platform: process.platform,
  selfPid: process.pid,
  cores: availableParallelism,
  loadavg,
  cpuTimes: () =>
    cpus().reduce((sum, { times }) => ({ busy: sum.busy + times.user + times.nice + times.sys + times.irq, idle: sum.idle + times.idle }), { busy: 0, idle: 0 }),
  totalmem,
  freemem,
});

const pollers = {
  repos: new Poller(
    'repos',
    (): Promise<Repo[]> => {
      const busy = reposWithSessions();
      return repoScanner.scan(settings.roots(), settings.get('scanDepth'), (repoPath) => busy.has(repoPath));
    },
    {
      intervalMs: TIMING.poll.reposMs,
      onData: (repos) => {
        packages.ensureFresh(repos);
        keepKnownRepos(repos);
      },
      demand,
    },
  ),
  sessions: new Poller('sessions', readSessions, {
    intervalMs: TIMING.poll.sessionsMs,
    onData: (data: SessionsResult): void => {
      void folderAccess.refresh();
      restoreTabs(data.sessions).catch((err) => console.error(`Could not restore the terminal tabs: ${err instanceof Error ? err.message : String(err)}`));
      notifyChanges(data.sessions);
      void limitContinue.check().catch((err) => console.error(`Could not continue sessions after the plan limit: ${err instanceof Error ? err.message : String(err)}`));
      void handoff.check().catch((err) => console.error(`Could not ask the orchestrator to hand off: ${err instanceof Error ? err.message : String(err)}`));
      // A worker that waits on the orchestrator (not on a dialog) is told to it once.
      void workerAsks.check(data.sessions);
      // A review with its final report gives its slot back, then the queue may start.
      void settleFinishedReviews().then(() => drainQueue());
      // A review with the legal advisor: its law-research rounds run and its coordinator is told.
      void advanceLawResearch();
      // A task whose worker waits on you says so on its card in Tasks.
      tasks
        .sync(data.sessions)
        .then(() => {
          // Once, the first time sessions are listed: which tasks got their session ids and which could not be recovered.
          const filled = tasks.backfillResult();
          if (filled) console.log(`Task sessions: ${filled.joined} session ids recorded on ${filled.tasks} tasks${filled.unrecovered.length ? `; none could be recovered for ${filled.unrecovered.join(', ')}` : ''}.`);
        })
        .catch((err) => console.error(`Could not save the task board: ${err instanceof Error ? err.message : String(err)}`));
      // A worker that went idle with its report: the report is kept on its task until the orchestrator acknowledges it.
      tasks.recordReports(data.sessions, workerReports).catch((err) => console.error(`Could not save a worker report: ${err instanceof Error ? err.message : String(err)}`));
      // The first checkup waits for sessions, so it can tell whether transcripts are readable.
      if (!checkupStarted) {
        checkupStarted = true;
        pollers.checkup.start();
        leftovers.start();
      }
      cleanup.listRead();
    },
  }),
  mcp: new Poller('mcp', () => fetchMcp(run, TIMING.timeout.mcpMs), { intervalMs: TIMING.poll.mcpMs }),
  // Not on demand: the start queue goes on while nobody looks at the page.
  machine: new Poller('machine', () => machineWatch.read(), { intervalMs: TIMING.poll.machineMs, onData: () => drainQueue() }),
  findings: new Poller('findings', () => findingsReader.read(settings.findingsDir()), { intervalMs: TIMING.poll.findingsMs, demand }),
  limits: new Poller('limits', () => readLimits(paths.limits, Date.now(), TIMING.limitsMaxAgeMs), {
    intervalMs: TIMING.poll.limitsMs,
    onData: () => void announcePause(),
  }),
  setup: new Poller('setup', () => readSetup(run, home, process.env, settings.get('agent'), path.join(projectRoot, 'skills'), install.kind, settings.get('turnedOffSkills')), {
    intervalMs: (): number => setupIntervalMs(pollers.setup.snapshot.data, guide.status !== null),
    demand,
    onData: (report: SetupReport): void => {
      // A Claude Code update gets a fresh checkup.
      if (checkupStarted && report.claudeVersion !== pollers.checkup.snapshot.data?.version) void pollers.checkup.refresh();
      // After an update, once: can a new session still start in a repo folder macOS protects?
      void folderAccess.versionSeen(report.claudeVersion);
      // Whether law research may run on this Claude Code, or will be checked first, for Health and the review notes.
      void lawSandbox.peek().catch(() => undefined);
    },
  }),
  tokens: new Poller('tokens', () => (tokenLedger.track(tasks.list().flatMap(sessionIdsOf)), tokenLedger.update()), { intervalMs: TIMING.poll.tokensMs }),
  reviews: new Poller('reviews', async () => ({ files: await readReviews(paths.reviews, undefined, reviewAuthorship), catalog: await reviewCatalog() }), {
    intervalMs: TIMING.poll.reviewsMs,
    demand,
  }),
  checkup: new Poller(
    'checkup',
    (): Promise<CheckupReport> => {
      const live = (sessions() ?? []).filter((s) => s.live);
      return runCheckup({
        agent: settings.get('agent'),
        run,
        timeoutMs: TIMING.timeout.claudeMs,
        limits: pollers.limits.snapshot.data,
        transcripts: live.length ? live.some((s) => s.context !== null) : null,
        installDir: projectRoot,
        pty: checkPty(),
        // macOS only, as the reading behind it (processSnapshot): from the session list as last read.
        outlived:
          process.platform === 'darwin'
            ? async () => {
                const outlived = live.filter((s) => s.outlived).map((s) => ({ name: isOrchestrator(s) ? 'the orchestrator' : (s.name ?? s.id ?? s.sessionId.slice(0, 8)), why: s.outlived!.why }));
                // Only when the service itself predates the login: its pid, and how this claude stops it.
                if (!outlived.some((s) => s.why === 'daemon-before-login')) return { sessions: outlived };
                const [procs, stopAny] = await Promise.all([processSnapshot(), daemonStopTakesAny(run, TIMING.timeout.claudeMs)]);
                return { sessions: outlived, daemon: { pid: procs?.daemonPid ?? null, stopAny } };
              }
            : undefined,
        wsl: wslNotes(machineDeps(), { bulbboardHome: paths.dir, clone: projectRoot }),
        roots: { dirs: settings.roots(), home },
        jobsDir,
        service: claudeService,
        agentView,
        mods: { home, env: process.env, managedDir: agentView.managedDir, repos: repos().map((r) => r.path) },
        anchor: {
          settings: orchestratorSettings(),
          script: cliScript,
          time: async () => {
            const started = Date.now();
            await anchorFor(briefingDeps, null);
            return Date.now() - started;
          },
          outward: () => timeOutwardCheck(cliNode, cliScript, home),
        },
      });
    },
    { intervalMs: 6 * 3_600_000 },
  ),
};
type Source = keyof typeof pollers;

/**
 * Asks the Mac app where macOS stands on its notifications, without sending one (Health's tile for a denied app).
 * Only where the platform has such an app (src/platform/types.ts, appNotifications); null elsewhere: nothing runs.
 */
const appNotifications = platform.appNotifications;
const appNotificationsPoller: Poller<NotificationsSeen> | null = appNotifications
  ? new Poller<NotificationsSeen>('appNotifications', async () => seenAfter(appNotificationsPoller!.snapshot.data, await appNotifications.ask()), {
      intervalMs: TIMING.poll.appNotificationsMs,
      demand,
    })
  : null;

/**
 * Whether gh is ready for push-branch (src/ghReady.ts), for Health: checked only while Push and open pull requests
 * without asking is on, and again at once when it is turned on (actionContext.ghReady).
 */
const ghPoller = new Poller<string | null>('ghReady', async () => (settings.get('pushBranch') === 'on' ? ghAdvice(run) : null), { intervalMs: TIMING.poll.ghReadyMs, demand });

/** Runs `anchor --outward ask` on git status as a worker's hook does; ms, or null when it fails or does not let it pass. */
function timeOutwardCheck(node: string, script: string, cwd: string): Promise<number | null> {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(node, [script, 'anchor', '--outward', 'ask'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const kill = setTimeout(() => child.kill(), 10_000);
    child.stdout.on('data', (c: Buffer) => (out += c));
    child.on('error', () => (clearTimeout(kill), resolve(null)));
    child.on('close', (code) => {
      clearTimeout(kill);
      resolve(code === 0 && out.trim() === '' ? Date.now() - started : null);
    });
    child.stdin.end(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git status' }, cwd }));
  });
}
let checkupStarted = false;

const sessions = () => pollers.sessions.snapshot.data?.sessions ?? null;
const isOrchestrator = (s: Session) => isOrchestratorSession(s, paths.orchestrator);
const orchestrator = () => findOrchestrator(sessions(), paths.orchestrator);
const nameOf = (s: SessionView) => (isOrchestrator(s) ? 'The orchestrator' : (s.name ?? s.sessionId.slice(0, 8)));

// ---------- notifications ----------

const watch = new ActivityWatch();
const notifyLevel = () => settings.get('notifications') as NotifyLevel;

/**
 * Shows a notice. When the Mac app ran and declined it, the notice went out through Script Editor (its icon,
 * not Bulbboard's): the log says so, with the reason, each time the reason changes and not for every notice.
 */
const declinedNote = new DeclinedNote();
function notify(notice: Notice): void {
  void platform.notify(notice).then((sent) => {
    const line = declinedNote.line(sent);
    if (line) console.log(`${new Date().toISOString()} ${line}`);
    // The app said why it did not post: Health's tile follows it at once, not at the next poll.
    if (appStateChanged(sent)) void appNotificationsPoller?.refresh();
  });
}

function notifyChanges(list: SessionView[]): void {
  // A worker that waits on the orchestrator is no call for the person: no "waiting for you" notice, no "finished" one either.
  const watched = list.map((s) =>
    watchedOf(s.asked && s.askedTo === 'orchestrator' ? { ...s, activity: 'busy' } : s, { orchestrator: isOrchestrator(s), name: nameOf(s), where: isOrchestrator(s) ? 'Orchestrator' : (repoNameFor(s.cwd) ?? s.cwd) }),
  );
  for (const notice of watch.changes(watched, notifyLevel())) notify(notice);
}

// ---------- terminal tabs across restarts ----------

/** Tabs are saved only after the saved ones were restored, and not while shutting down. */
let tabsRestored = false;
let shuttingDown = false;
/** Set once the saved tabs were reattached, so the page knows an update's restart is complete. */
let tabsReady = false;
const logTabs = (line: string) => console.log(`${new Date().toISOString()} ${line}`);
const tabStore = new TabStore({ file: paths.tabs, dir: paths.tabSnapshots, log: logTabs });
/** tabs.json could not be read at start; Calls for you says so, and where it went, until the page dismisses it. */
let tabRecovery: TabRecovery | null = null;

/** Never throws: an update saves the tabs before it changes anything (src/updates.ts). */
async function saveTabs(): Promise<void> {
  if (!tabsRestored || shuttingDown) return;
  const tabs = terminals.list().flatMap((t) => (t.kind === 'attach' && !t.exited && t.target ? [{ target: t.target, label: t.label }] : []));
  await tabStore.save(tabs).catch((err) => console.error(`Could not save the terminal tabs: ${err instanceof Error ? err.message : String(err)}`));
}

/** Reattaches the tabs that were open when Bulbboard last stopped, for sessions still running. */
async function restoreTabs(list: SessionView[]): Promise<void> {
  if (tabsRestored) return;
  tabsRestored = true;
  try {
    const { tabs, recovered } = await tabStore.load();
    tabRecovery = recovered;
    reattachTabs(
      tabs,
      (target) => list.some((s) => s.kind === 'background' && s.live && s.id === target),
      ({ target, label }) => terminals.open({ kind: 'attach', target, label: label.slice(0, 80) }),
      logTabs,
    );
    await saveTabs();
  } finally {
    // The page waits for this after an update; a restore that failed must not keep it waiting.
    tabsReady = true;
  }
}

// ---------- version and updates (docs/updates.md) ----------

const publicDir = path.join(projectRoot, 'public');
// Where xterm is, as Node finds it: with `npm install bulbboard` in a project it is not under projectRoot.
const { xterm: modulesDir, fit: fitModulesDir } = xtermModuleDirs(import.meta.url, projectRoot);
/** Once an update switches the files (or from the start, for a clone), this server keeps sending the page it had until it restarts. */
const page = new FrozenPage(() => staticFiles(publicDir, modulesDir, fitModulesDir));
/** The version and commit this server started with, and whether the disk moved on since (a pull, a merge). */
const buildWatch = new BuildWatch({
  root: projectRoot,
  gitEnv: () => safeGitEnv(run, projectRoot, TIMING.timeout.gitMs),
  // A Homebrew upgrade removes the Cellar this runs from; the files that start next are at the saved opt path.
  stableRoot: install.stableRoot ?? projectRoot,
  onRootGone: () => void updater.restartAfterUpgrade(),
  // A newer build on disk: the restart onto it, once the files stay unchanged and nothing would be cut off (docs/updates.md).
  onChecked: onBuildChecked(() => updater),
  run,
});
await buildWatch.start();
/** The folder Bulbboard runs from, as started and as its real path: a heavy run there holds a restart up (src/restartBlockers.ts). */
const runFolders = [...new Set([projectRoot, await realpath(projectRoot).catch(() => projectRoot)])];
/** When a page last polled with its Update window open (src/server.ts, updateWindowSeen); the restart by itself waits while it is recent. */
let updateWindowSeenAt = 0;
/** A page polls every few seconds, and a hidden one less often: an Update window not heard of for this long counts as closed. */
const UPDATE_WINDOW_MS = 15_000;
// A clone is updated by git under a running server (a pull, a merge, a release script) and an npm install is replaced in place by `npm i -g`:
// the page it sends is the one it started with, until it restarts (docs/updates.md). Homebrew keeps each version in a folder of its own.
if (install.kind === 'clone' || install.kind === 'npm') await page.pin();
/** The Mac app in ~/Applications against this install's source: "Rebuild the app" on the page (macOS only). */
const appWatch =
  process.platform === 'darwin'
    ? new AppWatch({ home, root: projectRoot, stableRoot: install.stableRoot ?? projectRoot, env: process.env, run })
    : null;
await appWatch?.start();
const updater = new Updater({
  root: projectRoot,
  gitEnv: () => safeGitEnv(run, projectRoot, TIMING.timeout.gitMs, { credentials: true }),
  install,
  current: await readVersion(projectRoot),
  home,
  restartBlockers: (by) =>
    restartBlockers({
      terminals: terminals.list(),
      startsInFlight: control.startsInFlight(),
      queueStarting: startQueue.startingNames(),
      heavyRuns: heavyRunsNow(heavyRunDir(paths.dir)).filter((r) => inRunFolder(r.cwd, runFolders)).map((r) => r.command),
      releasing: buildWatch.gitDir !== null && releaseRunning(buildWatch.gitDir, alive),
      updateWindowOpen: by === 'itself' && Date.now() - updateWindowSeenAt < UPDATE_WINDOW_MS,
    }),
  checkEnabled: () => updateChecksOn(settings),
  autoRestart: () => autoRestartOn(settings),
  claudeVersion: () => installedClaudeVersion(run),
  releaseBase: releaseBaseOf(await readFile(path.join(projectRoot, 'package.json'), 'utf8').catch(() => '')),
  // Update on a Homebrew or npm install: a terminal tab whose command the updater fixes (src/terminals.ts, updateCommand).
  openUpdateTab: (spec) => terminals.open(spec),
  run,
  cacheFile: path.join(paths.cache, 'updates.json'),
  uid: process.getuid?.() ?? 0,
  pid: process.pid,
  startedAt: Date.now(),
  saveTabs,
  tabsRestored: () => tabsReady,
  // The restart outlives this process: launchd stops it, and stopAll must not stop launchctl first.
  detach: (command, args) =>
    void spawn(command, args, { detached: true, stdio: 'ignore', env: childEnv() })
      .on('error', (err) => console.error(`Could not run ${command}: ${err.message}`))
      .unref(),
  recordFile: path.join(paths.dir, UPDATE_RECORD),
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  freezePage: () => page.freeze(),
  thawPage: () => page.thaw(),
  build: () => buildWatch.view(),
  ...(appWatch ? { app: { stale: () => appWatch.stale, build: () => appWatch.view(), rebuild: () => appWatch.rebuild() } } : {}),
  // The npm beside this node, as in a terminal; a login item's PATH may not have it.
  npm: (await exists(path.join(path.dirname(process.execPath), 'npm'))) ? path.join(path.dirname(process.execPath), 'npm') : 'npm',
});
await updater.load();

// ---------- usage pause ----------

/** Set by "Resume anyway": the reset time of the window that caused the pause. */
let resumedUntil: number | null = await loadResume(paths.resume);
/** Each pause is told once per window, so the orchestrator is not woken again with nothing new. */
const announced = new PauseNotices();
const notified = new PauseNotices();
const noLimits = { fiveHour: null, sevenDay: null, weeklyOnly: false, readAt: null };
const pause = (): PauseState => pauseState(pollers.limits.snapshot.data ?? noLimits, pauseLines(), resumedUntil);

/** Tells the orchestrator once per pause, when it is idle enough to take a message. */
async function announcePause(): Promise<void> {
  const now = pause();
  if (notified.pending(now)) {
    notified.told(now);
    if (notifyLevel() !== 'off') {
      const text = {
        title: 'New work is paused',
        message: `${Math.round(now.usedPercent ?? 0)}% of the ${now.window === 'fiveHour' ? '5-hour' : 'weekly'} limit. Resume on the page, or wait for the reset.`,
      };
      // No names or folders in it, so notify-send on Linux may show it as it is.
      notify({ ...text, plain: text, path: INBOX_PATH });
    }
  }
  const orch = orchestrator();
  if (!announced.pending(now) || !orch?.live || orch.activity !== 'idle' || !orch.id) return;
  announced.told(now);
  const window = now.window === 'fiveHour' ? '5-hour' : 'weekly';
  const resets = now.resetsAt ? new Date(now.resetsAt).toLocaleString() : 'its reset';
  const result = await control.send(
    orch.id,
    `[Bulbboard] Plan usage is at ${Math.round(now.usedPercent ?? 0)}% of the ${window} limit (the pause line of that window is ${pauseLines()[now.window ?? 'fiveHour']}%). ` +
      `Starting and messaging sessions through ${CLI} is paused until ${resets} or until ${settings.operator()} resumes on the page. ` +
      `Let running workers finish and tell ${settings.operator()}.`,
  );
  if (!result.ok) announced.forget(now);
}

// ---------- keep awake ----------

/** The system's sleep holder (caffeinate, systemd-inhibit) as the keepAwake setting says, checked as often as sessions are read and on a change. */
const keepAwake = new KeepAwake({ spawn: spawnDaemon, hold: platform.keepAwake });
const updateAwake = () => keepAwake.update(keepAwakeMode(settings.get('keepAwake')), sessions(), pollers.sessions.snapshot.updatedAt);
let awakeTimer: NodeJS.Timeout | undefined;

// ---------- sessions and terminals ----------

const terminals = new TerminalManager({
  spawn: spawnPty,
  max: () => settings.get('maxTerminals'),
  home,
  onChange: () => void saveTabs(),
  // The end of an update tab decides whether Bulbboard restarts (src/updates.ts); its output says why it did not.
  onEnd: (info, output) => void updater.updateTabEnded({ ...info, output }),
});
/** The brief a resumed conversation began with, from its transcript; null for one without (or not found). */
async function resumedBrief(sessionId: string, cwd: string) {
  const file = await transcriptOf(projectsDir, sessionId, cwd);
  return file ? transcriptBrief(file) : ('unreadable' as const);
}
/** How each session Bulbboard started was started (src/workerKinds.ts): what a resume's settings follow. */
const workerKinds = await WorkerKinds.load(path.join(paths.dir, 'worker-kinds.json'), { problem: (line) => console.error(`${new Date().toISOString()} [workers] ${line}`) });
/**
 * What Claude Code loads, as the person last saw it (src/configWatch.ts): compared at each worker's start and resume, a
 * change shows on Health; with the setting Hold worker starts on, no worker is started or resumed until the person
 * acknowledges it there or in the chat.
 */
const configWatch = new ConfigWatch(
  path.join(paths.dir, 'config-seen.json'),
  { home, env: process.env, managedDir: agentView.managedDir, repos: () => repos().map((r) => r.path), problem: (line) => console.error(`${new Date().toISOString()} [config] ${line}`) },
  // Workers ran before: a missing record was lost, not never made, and everything counts as new until the person looks.
  { earlierRuns: () => existsSync(path.join(paths.dir, 'worker-kinds.json')), hold: () => settings.get('configHold') === 'on' },
);
await configWatch.load();
const configHold = (s: { id: string | null; sessionId: string; name?: string | null; cwd: string }) => resumeHold(configWatch, (x) => workerKinds.kindNow(x), s);
/**
 * Ends what sessions left running once they ended (src/leftovers.ts): after a stop or a replacement here,
 * and on start and every few minutes for sessions that ended any other way. macOS only, as processSnapshot.
 */
const leftovers = await LeftoverReaper.load({
  snapshot: processSnapshot,
  envOf: (pids, procs) => readEnvs(run, pids, procs, TIMING.timeout.claudeMs),
  sessions,
  signal: (pid, signal) => process.kill(pid, signal),
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  uid: process.getuid?.() ?? -1,
  selfPid: process.pid,
  claudeDir,
  home,
  stateFile: paths.leftovers,
  // Secrets in a command line are taken out before it is kept, and counted where Activity shows them.
  onScrub: (where, hits) => redactions.record(where, hits),
});

const control = new SessionControl({
  run,
  spawnPty,
  home,
  timeoutMs: TIMING.timeout.startMs,
  service: claudeService,
  maxBackground: () => settings.get('maxBackground'),
  // A resumed conversation gets Compact at as a new start does (src/actions/sessions.ts).
  sessionEnv: () => (settings.get('compactAt') > 0 ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(settings.get('compactAt')) } : undefined),
  // The orchestrator's folder gets the anchor hook; a worker with a brief gets its own (src/workerSettings.ts),
  // on a start from the brief it goes out with, on a resume from its transcript's first message.
  sessionSettings: async (cwd, about) => {
    const orchestrator = sessionSettingsFor(cwd, paths.orchestrator, cliNode, cliScript);
    if (orchestrator) return { settings: orchestrator };
    const hooks = { node: cliNode, script: cliScript, findingsDir: settings.findingsDir() };
    if ('brief' in about) {
      const found = about.brief === null ? null : briefIn(about.brief);
      return found ? { settings: workerSettings(found.kind, hooks) } : {};
    }
    const resumed = await resumeSettings(await workerKinds.kindOf(about).catch(() => null), () => resumedBrief(about.sessionId, about.cwd), hooks);
    if (resumed.note) console.error(`${new Date().toISOString()} [workers] ${about.id ?? about.sessionId}: ${resumed.note}`);
    return resumed;
  },
  // The kind a session was started as, so its resumes keep its settings whatever its transcript says.
  // A worker's start waits while a change of Claude Code's configuration waits on Health (with the hold on), and keeps the branches its
  // repo has before anything of it runs: none of them becomes its own (src/workerKinds.ts).
  beforeStart: async (input) => {
    if (input.cwd === paths.orchestrator || startKind(input) === 'none') return null;
    const held = await startHold(configWatch, input.name, input.cwd);
    if (held) return held;
    const tree = gitTreeAt(input.cwd);
    if (!tree) return { repo: { common: '', branches: [] } };
    // What origin names now, kept so push-branch pushes only while it names the same (src/pushBranch.ts); none without origin.
    const origin = await readOrigin(input.cwd, run);
    return { repo: { common: tree.common, branches: localBranches(tree.common), origin: 'failed' in origin ? { fetch: [], push: [] } : origin.repos } };
  },
  started: async (id, input, repo) => {
    if (input.cwd === paths.orchestrator) return;
    await workerKinds.record(id, startKind(input), repo).catch((err) => console.error(`${new Date().toISOString()} [workers] Could not keep the kind of ${id}: ${err instanceof Error ? err.message : String(err)}`));
  },
  // A resume (a wake, a queued wake, a model switch) gets a new id: its kind, branch and start record follow it.
  resumed: async (id, from) => void (await workerKinds.carry(from, id)),
  machineRoom: () =>
    settings.get('adaptToMac') === 'on'
      ? assess(
          pollers.machine.snapshot.data,
          { busyLoadPercent: settings.get('busyLoadPercent'), minFreeMemoryPercent: settings.get('minFreeMemoryPercent') },
          settings.get('maxBackground'),
        )
      : null,
  sessions,
  isReserved: isOrchestrator,
  afterChange: () => void pollers.sessions.refresh(),
  // Kept in memory at once; a save that fails is logged and the text is still typed.
  typing: (cwd, text) =>
    cwd === paths.orchestrator
      ? typedLedger.record(text).catch((err) => console.error(`Could not save ${paths.typedIntoOrchestrator}: ${err instanceof Error ? err.message : String(err)}`))
      : undefined,
  atFirstPrompt: (s) => s.fresh === true,
  asked: (s) => s.asked === true,
  hasConversation: (s) => s.context !== null,
  // The job file again, not the last list's reading: a model switch must not cut off what still runs.
  leftRunning: async (s) => {
    const job = s.id ? await readJob(jobsDir, s.id) : null;
    const kinds = finishedWithBackground(job?.state ?? null, job);
    return kinds ? leftRunningWords(kinds) : null;
  },
  limitResetsAt: (s) => s.limit?.resetsAt ?? null,
  // A review session resumes only inside its sandbox, whoever wakes it or switches its model; a worker, with the hold
  // on, only while Claude Code's configuration is as the person last saw it.
  resumeArgs: async (s) => (await resumeInSandbox(s, paths.reviews)) ?? (await configHold(s)),
  confirmStart: (id) => folderAccess.waitForStart(id),
  // Calls for you then names the folder and offers Trust (src/trust.ts).
  untrusted: (cwd, name) => trustWatch.refusedStart(cwd, name),
  // A session that outlived a logout (src/outlived.ts): only such a one may be restarted, from the page.
  outlived: (s) => s.outlived ?? null,
  ownProcesses: (s) => ownProcesses(s, ownProcessDeps),
  leftBehind: (host) => leftBehind(host, ownProcessDeps),
  leftovers: {
    record: (s) => leftovers.record(s),
    afterStop: (recorded, s, reason) => leftovers.afterStop(recorded, s, reason),
    beforeWake: (s) => leftovers.beforeWake(s),
  },
});

/**
 * Types "continue" into sessions the plan limit stopped once it resets (the continueAfterLimit
 * setting): the orchestrator first, then the workers. Only into a free input field, never into a dialog
 * or unsent text. Each message goes to server.log and onto Activity.
 */
const limitContinue = new LimitContinue({
  // Not while new work is paused at the pause line (another window may still be nearly used up).
  enabled: () => settings.get('continueAfterLimit') === 'on' && !pause().paused,
  setting: () => settings.get('continueAfterLimit') === 'on',
  sessions,
  isOrchestrator,
  send: (id, text) => control.send(id, text, { onlyAtInput: true }),
  log: (line) => console.log(line),
  // On disk, so a reset passed while the Mac slept or the server was down gets its round once, after.
  handled: await HandledStops.load(paths.limitContinue),
});

/**
 * A worker that ends its turn with a question or a wait waits on the orchestrator first: Bulbboard tells the orchestrator
 * once (the worker's name, the last line of its reply), and only a question the orchestrator passes on (`ask-person`)
 * reaches Calls for you. The routing runs in readSessions, so it stands before this exists: a read is never earlier.
 */
const workerAsks = await WorkerAsks.load({
  isOrchestrator,
  hasTask: (s) => taskOfSession(tasks.list(), s) !== null,
  send: (id, text) => control.send(id, text, { onlyAtInput: true }),
  cli: () => cli,
  operator: () => settings.operator(),
  log: (line) => console.log(line),
  file: paths.workerAsks,
});

/**
 * Hands the orchestrator off to a fresh session once its context passes the handoffAt setting (or on
 * Hand off the orchestrator): asks it once, while idle and never into a dialog or unsent text, and when
 * it runs `bulbboard handoff --ready`, starts the new one as Open orchestrator does, then stops the old.
 */
const handoff = await Handoff.load({
  limit: () => settings.get('handoffAt'),
  orchestrator,
  send: (id, text) => control.send(id, text, { onlyAtInput: true }),
  start: async (prompt) => {
    await prepareWorkspace(paths.orchestrator, brief());
    return control.start(orchestratorStart(paths.orchestrator, prompt));
  },
  stop: (id) => control.stop(id),
  cli: () => cli,
  note: () => writeHandoffNote(briefingDeps),
  operator: () => settings.operator(),
  log: (line) => console.log(line),
  // An open terminal tab of the old orchestrator follows to the new one; the old tab shows it ended.
  onHandedOff: (record) => {
    if (!record.newId || !terminals.list().some((t) => t.kind === 'attach' && !t.exited && t.target === record.oldId)) return;
    const opened = terminals.open({ kind: 'attach', target: record.newId, label: 'Orchestrator' });
    if ('error' in opened) console.error(`Could not open the new orchestrator's terminal: ${opened.error}`);
  },
  file: paths.handoff,
});

/**
 * Starts, reviews and wakes that found no room wait here and start by themselves once there is room
 * (src/startQueue.ts), in the order they came; each read of the session list or of the Mac tries the
 * first. One a session asked for waits on while new work is paused at the plan usage line.
 */
const startQueue = await StartQueue.load({
  file: paths.startQueue,
  control,
  sessions,
  held: (entry) => {
    const now = pause();
    return !entry.fromPage && now.paused ? `New work is paused at ${Math.round(now.usedPercent ?? 0)}% plan usage, until ${settings.operator()} resumes or the window resets.` : null;
  },
  prepare: async (entry, input) => {
    const compactAt = settings.get('compactAt');
    const ready = { ...input, env: compactAt > 0 ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactAt) } : undefined };
    if (entry.work.kind !== 'review') return ready;
    // A review's sandbox, written again from its record (as for a wake); its folder was prepared when it was queued.
    const sandbox = await resumeInSandbox({ id: null, name: input.name, cwd: input.cwd }, paths.reviews);
    if (!sandbox || 'refused' in sandbox) return { refused: sandbox ? sandbox.refused : `The folder of review ${entry.work.review} is gone.` };
    return { ...ready, extraArgs: sandbox.args };
  },
  settled: async (entry, result) => {
    if (result.ok && result.id) {
      if (entry.work.kind === 'wake' || entry.work.kind === 'model') await starters.follow(entry.work.id, result.id);
      // A review keeps no starter: the session that asked for it may not resume it (src/actions/reviews.ts).
      else if (entry.by && entry.work.kind !== 'review') await starters.record(result.id, entry.by);
    }
    if (entry.work.kind === 'review') await reviewStarted(entry.work.review, entry.name, result);
    void pollers.sessions.refresh();
  },
  log: (line) => console.log(line),
});
/** Tries the first queued start; never throws. */
let settling = false;
/** Stops the sessions of finished reviews (src/reviewSettle.ts); one pass at a time. */
async function settleFinishedReviews(): Promise<void> {
  if (settling) return;
  settling = true;
  try {
    const roots = await reviewRoots(paths.reviews);
    // Reading every review folder costs more than this check: nothing to do unless a review session lives.
    if (!(sessions() ?? []).some((s) => s.kind === 'background' && s.live && roots.some((r) => isInside(s.cwd, r)))) return;
    const stopped = await settleReviews({
      reviewsDir: paths.reviews,
      roots,
      read: () => readReviews(paths.reviews, Number.POSITIVE_INFINITY, reviewAuthorship),
      sessions,
      stop: (id) => control.stop(id),
      write: (record) => writeRecord(paths.reviews, record),
    });
    if (stopped.length) void pollers.reviews.refresh();
  } catch (err) {
    console.error(`Could not stop a finished review: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    settling = false;
  }
}

/** The reviews whose law-research round runs in this process now (src/lawResearch.ts). */
const lawRunning = new Set<string>();
let advancingLaw = false;
/** Runs the law-research rounds the coordinators asked for, and tells them; one pass at a time. */
async function advanceLawResearch(): Promise<void> {
  if (advancingLaw) return;
  advancingLaw = true;
  try {
    const roots = await reviewRoots(paths.reviews);
    if (lawRunning.size === 0 && !(sessions() ?? []).some((s) => s.kind === 'background' && s.live && roots.some((r) => isInside(s.cwd, r)))) return;
    await advanceLaw(
      {
        reviewsDir: paths.reviews,
        read: () => readReviews(paths.reviews, Number.POSITIVE_INFINITY, reviewAuthorship),
        write: async (record) => {
          await writeRecord(paths.reviews, record);
          void pollers.reviews.refresh();
        },
        sessions,
        research: (args, cwd, timeoutMs) => run('claude', args, { cwd, timeoutMs }),
        // Only while its input field is free, as Bulbboard's other automatic lines go.
        send: (id, text) => control.send(id, text, { onlyAtInput: true }),
        seen: (dir) => realpath(dir).catch(() => dir),
        sandbox: () => lawSandbox.gate(),
      },
      lawRunning,
    );
  } catch (err) {
    console.error(`Could not run a law-research round: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    advancingLaw = false;
  }
}

function drainQueue(): void {
  startQueue.drain().catch((err) => console.error(`Could not start from the queue: ${err instanceof Error ? err.message : String(err)}`));
}

/** A review's record once its session started or could not start, from the queue or at once. */
async function reviewStarted(id: string, name: string, started: ActionResult): Promise<void> {
  const file = (await readReviews(paths.reviews, Number.POSITIVE_INFINITY)).find((f) => f.record.id === id);
  if (!file) return;
  const record: ReviewRecord = started.ok
    ? { ...file.record, status: started.queued ? 'queued' : 'started', session: { name, id: started.id ?? null }, error: null }
    : { ...file.record, status: 'failed', error: started.message };
  await writeRecord(paths.reviews, record);
  void pollers.reviews.refresh();
}

/**
 * Claude Code's trust of the folders Bulbboard needs: every scanned repo, the orchestrator's folder and the
 * reviews folder; and the starts it refused as untrusted. Only the page grants trust (src/actions/trust.ts).
 */
const trustWatch = new TrustWatch({
  file: claudeConfigFile(home),
  home,
  backupDir: path.join(paths.dir, 'trust-backups'),
  folders: () => [
    ...repos().map((r) => ({ folder: r.path, kind: 'repo' as const, name: r.name, root: r.root })),
    { folder: paths.orchestrator, kind: 'orchestrator' as const, name: 'Orchestrator', root: null },
    { folder: paths.reviews, kind: 'reviews' as const, name: 'Reviews', root: null },
  ],
});

/** Starts macOS refused, and one check after each Claude Code update (src/macAccess.ts). */
const folderAccess = await AccessWatch.load({
  jobsDir,
  file: path.join(paths.dir, 'claude-access.json'),
  home,
  folders: () => pollers.repos.snapshot.data?.map((r) => r.path) ?? null,
  start: (cwd, name) => control.start({ cwd, name, prompt: null, reserved: true }),
  remove: async (id) => void (await run('claude', ['rm', id], { cwd: home, timeoutMs: TIMING.timeout.claudeMs })),
  // The documented state from claude agents --json; the job file only for what it lacks (why a start failed).
  listedState: async (id) => {
    const listed = await fetchSessions(run, TIMING.timeout.claudeMs, { service: claudeService, agentView }).catch(() => null);
    const matches = (listed?.sessions ?? []).filter((s) => s.kind === 'background' && s.id === id).sort((a, b) => Number(b.live) - Number(a.live));
    return matches[0]?.state ?? null;
  },
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
});

/** Removes stopped sessions by the rules in Settings, through control.remove; see src/cleanup.ts. */
const cleanup = await SessionCleanup.load({
  stateFile: paths.cleanup,
  jobsDir,
  archiveDir: paths.sessionArchive,
  reviewsDir: paths.reviews,
  orchestratorDir: paths.orchestrator,
  policy: () => ({ afterDays: settings.get('removeStoppedAfterDays'), keepPerRepo: settings.get('keepStoppedPerRepo') }),
  archiveLimits: () => limitsOf(settings.get('archiveMaxGb'), settings.get('archiveKeepDays')),
  listSessions: async () => {
    // Counted per repo, so the repos are scanned once first; and never on an old or failed read.
    if (!pollers.repos.snapshot.data) await pollers.repos.refresh();
    await pollers.sessions.refresh();
    const read = pollers.sessions.snapshot;
    if (read.error || !read.data) throw new Error(`Could not read the sessions: ${read.error ?? 'no list yet'}`);
    return read.data.sessions;
  },
  latestSessions: sessions,
  // A stopped session queued to be woken would fail its wake once removed.
  queued: () => startQueue.waitingToWake(),
  repoPaths: () => repos().map((r) => r.path),
  remove: (id) => control.remove(id),
});

const repos = () => pollers.repos.snapshot.data ?? [];
const repoRefs = () => repos().map((r) => ({ path: r.path, name: r.name }));
const reviewRoleRefs = async () => (await reviewCatalog()).roles.map((r) => ({ id: r.id, name: r.name, lane: r.lane, defaultModel: r.defaultModel, file: r.file }));
const agentMatrix = matrixReader(async () =>
  readAgentMatrix({
    home,
    repos: repoRefs(),
    orchestrator: paths.orchestrator,
    reviews: paths.reviews,
    cacheFile: paths.usageCache,
    reviewRoles: await reviewRoleRefs(),
    projectRoot,
    turnedOff: settings.get('turnedOffSkills'),
    archiveDir: agentArchiveDir(paths.dir),
    now: Date.now(),
  }),
);
const agentRemoval = agentRemover({
  list: async () => listSources({ home, repos: repoRefs(), reviewRoles: await reviewRoleRefs(), projectRoot, turnedOff: settings.get('turnedOffSkills') }),
  home,
  repos: repoRefs,
  archiveDir: agentArchiveDir(paths.dir),
  changed: () => agentMatrix.forget(),
});

/** The person's modules; <prefix>MODULES=off starts without them (docs/modules.md). */
const modules = createModuleStore({ dir: paths.modules, approvals: paths.moduleApprovals, off: envVar(process.env, 'MODULES') === 'off' });
/** Each call a module makes to its own server, without its content (Settings › Modules shows the latest). */
const moduleCalls = createCallLog(paths.moduleCalls);
/** The relay to a module's own server: only to addresses you allowed (src/moduleProxy.ts). */
const relay = createProxy({ allowed: (id) => modules.allowed(id), log: (entry) => moduleCalls.add(entry) });
/** The server parts of approved modules (src/moduleServer.ts); loaded once the server listens. */
const moduleServer = createModuleServer({ store: modules, hooks, relay: (id, ask) => relay.fetch(id, ask), dataDir: paths.moduleData, operator: () => settings.operator() });
/** GET /api/modules: what the store found, with each server part's state and its latest relayed calls. */
const listModules = async () => {
  // A server part that may no longer run is taken out before its state is shown (moduleServer.check).
  await moduleServer.check().catch((err) => console.error('Could not check the modules’ server parts:', err));
  const answer = await modules.list();
  return { ...answer, modules: answer.modules.map((m) => (m.ok ? { ...m, serverStatus: moduleServer.status(m.id), calls: moduleCalls.recent(m.id) } : m)) };
};

/** What the actions in src/actions/*.ts work with. */
/** What the anchor and the handoff file are made of (src/briefing.ts). Read when asked, so it may come before what it reads. */
const briefingDeps: BriefingDeps = {
  decisions: () => decisions.active(),
  agedDecisions: () => decisions.recentlyAged(AGED_SHOWN_MS),
  dashboard: dashboardState,
  sessions,
  isOrchestrator,
  orchestratorDir: paths.orchestrator,
  projectsDir,
  reviewsDir: paths.reviews,
  noteDir: paths.handoffNotes,
  operator: () => settings.operator(),
  cli: () => cli,
  onScrub: (where, hits) => redactions.record(where, hits),
};

/** The dashboard state as the page reads it; the anchor reads it too (Calls for you, the board). */
async function dashboardState(): Promise<DashboardState> {
  // Pollers that stood still while nobody asked run now; the answer waits a moment for them.
  const woken = demand.asked();
  if (woken) await waitAtMost(woken, TIMING.wakeWaitMs);
  return buildState({
    roots: settings.roots(),
    repos: pollers.repos.snapshot,
    sessions: pollers.sessions.snapshot,
    mcp: pollers.mcp.snapshot,
    findings: pollers.findings.snapshot,
    tokensSource: pollers.tokens.snapshot,
    packages,
    orchestratorDir: paths.orchestrator,
    terminals: terminals.list(),
    fleet: {
      maxBackground: settings.get('maxBackground'),
      busy: control.fleetBusy,
      capacity: control.capacity(),
      queue: startQueue.view(),
      started: startQueue.outcomes(),
    },
    keepAwake: keepAwake.status(),
    limits: pollers.limits.snapshot.data ?? noLimits,
    pause: pause(),
    toContinue: limitContinue.waiting(),
    handoff: handoff.view(),
    settings: settings.report(),
    setup: pollers.setup.snapshot.data,
    checkup: pollers.checkup.snapshot.data,
    tokens: pollers.tokens.snapshot.data,
    // Empty until the first read: tokens are then unknown (not zero) for every session and task.
    sessionTokens: tokenLedger.sessions(),
    sessionFolders: tokenLedger.folders(),
    guardrails: { file: paths.guardrailsMarkdown, max: MAX_GLOBAL, autoPerDay: MAX_AUTO_PER_DAY, items: guardrails.list(), suggestRetire: guardrails.retireCandidate()?.id ?? null },
    decisions: { file: paths.decisions, max: MAX_DECISIONS, recentKept: RECENT_KEPT, waitingKept: WAITING_KEPT, maxPinned: MAX_PINNED, items: decisions.list() },
    moduleNeeds: hooks.needs(),
    modules: hooks.states(),
    tasks: tasks.list(),
    ideas: ideas.list(),
    reviews: {
      dir: paths.reviews,
      roots: await reviewRoots(paths.reviews),
      files: pollers.reviews.snapshot.data?.files ?? [],
      catalog: pollers.reviews.snapshot.data ? catalogView(pollers.reviews.snapshot.data.catalog, paths.reviewers) : null,
    },
    hiddenRepos: hiddenRepos.list(),
    guide: { auto: guideAuto(), status: guide.status, tour: guide.tour, findings: findingsAnswered(guide) ? null : findingsOffer },
    cleanup: cleanup.view(sessions()),
    leftovers: leftovers.view(),
    operator: settings.operator(),
    updates: updater.view(),
    macApp: appWatch?.macAppView() ?? null,
    lawResearch: lawSandboxTile(lawSandbox.view()),
    personOnly: personGate.tile(),
    configChange: configWatch.holds() ? configTile(configWatch.pending()) : null,
    configPassed: configPassedTile(configWatch.passes()),
    configSeen: configSeenTile(configWatch.seenChanges()),
    appNotifications: appNotifications ? appNotificationsTile(appNotificationsPoller!.snapshot.data?.state ?? 'none', appNotifications.denied) : null,
    // Only while the setting is on: turned off, the last check no longer counts.
    ghReady: settings.get('pushBranch') === 'on' ? ghTile(ghPoller.snapshot.data ?? null) : null,
    startAtLogin: platform.startAtLogin?.status() ?? null,
    noStartAtLogin: platform.noStartAtLogin,
    access: folderAccess.view(),
    tabRecovery,
    trust: await trustWatch.view(),
  });
}

/** `bulbboard auto-merge` and its setting (src/autoMerge.ts): gh, the setting read now, the reviews as the gate reads them, the log. */
const autoMerge: AutoMergeDeps = {
  run,
  on: () => settings.get('autoMerge') === 'on',
  reviews: () => readReviews(paths.reviews, Number.POSITIVE_INFINITY, reviewAuthorship),
  logFile: paths.autoMerge,
  say: (message) => log('auto-merge', message),
};
// The setting off at the start (changed in the file while Bulbboard was not running): auto-merge goes off wherever Bulbboard turned it on.
if (settings.get('autoMerge') === 'off') {
  void disableAll(autoMerge, 'start').then((r) => {
    const words = disabledWords(r);
    if (words) log('auto-merge', words);
  }, (err: unknown) => log('auto-merge', `turning auto-merge off at the start failed: ${describeReason(err)}`));
}

const actionContext: ActionContext = {
  platform,
  autoMerge,
  home,
  projectRoot,
  paths,
  ghReady: async () => {
    await ghPoller.refresh();
    return ghPoller.snapshot.data ?? null;
  },
  run,
  settings,
  control,
  startQueue,
  starters,
  terminals,
  cleanup,
  folderAccess,
  trust: trustWatch,
  hiddenRepos,
  hiddenAgentNames,
  packages,
  guardrails,
  decisions,
  typedLedger,
  briefing: briefingDeps,
  handoffNote: () => writeHandoffNote(briefingDeps),
  tasks,
  ideas,
  updater,
  limitContinue,
  handoff,
  workerAsks,
  redactions,
  modules,
  moduleServer,
  pollers,
  sessions,
  repos,
  isOrchestrator,
  orchestrator,
  nameOf,
  pause,
  brief,
  reviewDefaults,
  reviewCatalog,
  agentMatrix,
  agentRemover: agentRemoval,
  builtInReviewers,
  drainQueue,
  reviewStarted,
  configWatch,
  lawSandbox: () => lawSandbox.peek(),
  lawRecheck: () => lawSandbox.recheck(),
  updateAwake,
  guideAuto,
  setGuide: (next) => {
    guide = next;
    if (findingsAnswered(next)) findingsOffer = null;
  },
  findingsOffer: () => (findingsAnswered(guide) ? null : findingsOffer),
  dismissTabRecovery: () => {
    tabRecovery = null;
  },
  setResumedUntil: (at) => {
    resumedUntil = at;
  },
};
const actions = actionTable(actionContext);

// Which session a CLI call comes from, by the process that sends it, never by the id it names alone.
const peers = peerDeps(run, PROOF_LIMIT_MS);
const sessionProof = new SessionProof({
  sessions,
  lookUp: (requests, deadline) => lookUp(requests, peers, deadline),
  lookUpTrees: (requests, deadline) => lookUpTrees(requests, peers, deadline),
  // A read already running is joined, not followed by another (src/sources/poller.ts, inflight).
  readSessions: () => pollers.sessions.inflight ?? pollers.sessions.refresh(),
  sessionsReadAt: () => pollers.sessions.dataFrom,
  log: (line) => console.error(`${new Date().toISOString()} [sessions] ${line}`),
});
// The person-only routes refuse a sender inside any live session (src/personOnly.ts).
const personGate = new PersonGate({
  origin: (socket) => sessionProof.fromSession(socket),
  processName: (pid) => processName(pid, peers),
  sessionName: (id) => {
    const found = sessions()?.find((s) => s.sessionId === id);
    return found ? nameOf(found) : null;
  },
  log: (line) => console.error(`${new Date().toISOString()} [person-only] ${line}`),
  file: paths.personOnly,
});
await personGate.load();

const server = createServer({
  token,
  proveSession: (claimed, socket) => sessionProof.prove(claimed, socket),
  personOnly: personGate,
  // <prefix>TOKEN wins over the file, so a new file would change nothing: rotation says so instead.
  rotateToken: envVar(process.env, 'TOKEN')
    ? undefined
    : async () => {
        token = await rotateToken(paths.token);
        // A redirect page made before holds a link that no longer works; nothing should keep it.
        await rm(path.join(paths.dir, 'open.html'), { force: true });
        return token;
      },
  // open.html goes once the page loaded through it (its ?open=<mark>), or when it is old.
  pageLoaded: (via) => void forgetOpenFile(paths.dir, via),
  publicDir,
  modulesDir,
  fitModulesDir,
  readStatic: page.read,
  // A frozen page is the one this server runs; otherwise the page comes from disk as it is now.
  build: {
    running: () => buildWatch.running,
    // The look at the disk is made for a frozen page too: it is what tells the lamp that the disk is newer.
    page: async () => {
      const disk = await buildWatch.check();
      return page.frozen ? buildWatch.running : disk;
    },
  },
  operator: () => settings.operator(),
  getState: dashboardState,
  updateWindowSeen: () => (updateWindowSeenAt = Date.now()),
  getSessions: () => {
    const list = attachUsage(sessions() ?? [], tokenLedger.sessions(), Date.now());
    const room = control.capacity();
    return {
      sessions: [
        ...list.map((s) =>
          isOrchestrator(s) ? apiSession(s, { name: ORCHESTRATOR_NAME, repo: 'orchestrator' }) : apiSession(s, { name: s.name, repo: repoNameFor(s.cwd) }),
        ),
        ...startQueue.view().map((e) => apiQueued(e, e.kind === 'review' ? 'review' : repoNameFor(e.cwd))),
        // Started, and not on the session list running yet: still not settled for `wait`, as a queued one is.
        ...control.arriving().map((a) => apiArriving(a, repoNameFor(a.cwd))),
      ],
      // For `bulbboard sessions` and `wait`: how many may start now, and the starts the queue gave up on.
      room: { used: room.used, max: room.max, free: room.free, full: room.full?.message ?? null, mac: room.machine?.summary ?? null },
      queueFailed: startQueue.outcomes().filter((o) => !o.ok),
      problem: claudeProblem(pollers.sessions.snapshot.error),
      listed: pollers.sessions.snapshot.data !== null,
    };
  },
  getMenuBar: () => {
    const updates = updater.view();
    const stale = staleBuild(updates);
    const view = menuBarView({
      sessions: sessions(),
      isOrchestrator,
      repoOf: (s) => repoNameFor(s.cwd),
      stale: stale ? { running: stale.running.label, disk: stale.disk.label, newer: stale.newer, restartsItself: updates.autoRestart.armed } : null,
      loginItem: updates.loginItem,
      startsAtLogin: platform.startAtLogin?.status().on ?? false,
      endingTabs: terminals.list().filter((t) => t.kind !== 'attach' && !t.exited).length,
    });
    return { ...view, quit: quitQuestion(view) };
  },
  refresh: (target) => {
    if (target.repo !== undefined) return packages.request(target.repo);
    // Read now reads every repo again, not only what is due.
    if (target.source === 'repos') repoScanner.forget();
    const poller = Object.hasOwn(pollers, target.source) ? pollers[target.source as Source] : hooks.poller(target.source);
    if (!poller) return false;
    void poller.refresh();
    return true;
  },
  sources: () => hooks.sources(),
  actions,
  moduleAction: (name) => hooks.action(name),
  commands: () => hooks.commands(),
  connectTerminal: (id, socket) => terminals.connect(id, socket),
  modules: { list: listModules, code: (id) => modules.code(id), fetch: (id, ask) => relay.fetch(id, ask) },
});

const url = `http://127.0.0.1:${port}/#token=${token}`;
const terminal = process.stdout.isTTY === true;
/** The link holds the token, so only a terminal gets it; without one stdout is a log (login item, Mac app). */
const shownLink = terminal ? url : `${CLI} url prints the link (it holds the token, so it stays out of this log).`;
/** Opens the page without the token in open's arguments; the printed link works if no browser comes up. */
const openInBrowser = () =>
  openPage(url, paths.dir, run, platform.os).then((problem) => {
    if (problem) console.error(`Could not open the page: ${problem}`);
  });

server.on('error', async (err: NodeJS.ErrnoException) => {
  if (err.code !== 'EADDRINUSE') {
    console.error(err.message);
    process.exit(1);
  }
  // Started twice (npm start while the login item runs): point at the one that is running.
  if (await bulbboardAnswers(port, token, { run, timeoutMs: TIMING.timeout.probeMs, ownerTimeoutMs: TIMING.timeout.portOwnerMs })) {
    const then = whenAlreadyRunning({ argv: process.argv, terminal });
    console.log(`Bulbboard is already running on port ${port}.\n`);
    console.log(`  ${shownLink}\n`);
    if (!terminal) console.log('No terminal (the login item): exit 1, so launchd tries again once the port is free.');
    if (then.open) void openInBrowser().then(() => process.exit(then.exitCode));
    else process.exit(then.exitCode);
    return;
  }
  console.error(`Port ${port} is already in use. Change "port" in ${paths.settings} or set ${ENV_PREFIX}PORT.`);
  process.exit(1);
});

server.listen(port, '127.0.0.1', () => {
  // The package has no install script, so nothing made node-pty's spawn-helper executable; without it no terminal starts.
  const pty = checkPty();
  if (pty.problem) console.error(pty.problem);
  // Only the copy that holds the port writes the orchestrator's instructions; a second start would
  // replace them with its own checkout's CLI path before learning the port is taken.
  prepareWorkspace(paths.orchestrator, brief()).catch((err) => console.error('Could not write the orchestrator instructions:', err));
  console.log('Bulbboard is running.\n');
  console.log(`  ${shownLink}\n`);
  console.log(`Repos under: ${settings.roots().join(', ')}`);
  console.log(`Settings:    ${paths.settings}`);
  console.log('Press Ctrl+C to stop. Background sessions keep running after Bulbboard stops.');
  void warnIfEvicted(projectRoot, run);
  void warnIfClaudeOld(run);
  // The checkup starts after the first session list (see the sessions poller).
  for (const poller of Object.values(pollers)) if (poller !== pollers.checkup) poller.start();
  // Not after the first session list: the archive is kept within its limits also when the list cannot be read.
  cleanup.start();
  appNotificationsPoller?.start();
  ghPoller.start();
  hooks.start();
  // The server parts of approved modules (docs/modules.md); the orchestrator's brief then gets their sections too.
  void moduleServer
    .loadAll()
    .then(() => prepareWorkspace(paths.orchestrator, brief()))
    .catch((err) => console.error('Could not load the modules’ server parts:', err));
  // A module whose files changed, whose approval went or whose folder was deleted stops within a minute.
  setInterval(() => void moduleServer.check().catch((err) => console.error('Could not check the modules’ server parts:', err)), 60_000).unref();
  awakeTimer = setInterval(updateAwake, TIMING.poll.sessionsMs);
  updateAwake();
  // A redirect page left by a start that no browser opened (or an older run) holds a link: sweep it now
  // and every half minute; one younger than OPEN_FILE_MAX_AGE_MS stays for a slow browser.
  void forgetOpenFile(paths.dir, null);
  setInterval(() => void forgetOpenFile(paths.dir, null), 30_000).unref();
  updater.start();
  if (shouldOpen({ argv: process.argv, firstStart, terminal })) void openInBrowser();
});

function shutdown(): void {
  shuttingDown = true;
  for (const poller of Object.values(pollers)) poller.stop();
  appNotificationsPoller?.stop();
  hooks.stop();
  clearInterval(awakeTimer);
  keepAwake.stop();
  cleanup.stop();
  leftovers.stop();
  updater.stop();
  buildWatch.stop();
  appWatch?.stop();
  terminals.closeAll();
  stopAll();
  // npm outdated is stopped: the private copies of your npm config its checks were using go now, not when they notice.
  removeLivePrivateNpmConfigs();
  server.closeAllConnections();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
