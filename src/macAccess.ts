import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, str } from './parsers/errors.ts';
import { serial } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

/**
 * macOS and the folders repos live in. Desktop, Documents and Downloads are guarded per app (System
 * Settings, Privacy & Security, Files and Folders), and a Claude Code update can make macOS stop
 * applying the switch to the new binary: new sessions there end with EPERM ("Operation not
 * permitted") until the switch is turned off and on again. iCloud Drive may also replace files with
 * placeholders (Optimize Mac Storage), which git and npm then wait to download. This module tells
 * those folders apart, reads Claude Code's job files for starts macOS refused, and checks once after
 * each Claude Code update whether a new session can start in a repo folder.
 */

/** Guarded by macOS per app, below your home folder. */
export const PROTECTED_FOLDERS = ['Desktop', 'Documents', 'Downloads'] as const;
/** The two of them iCloud's "Desktop & Documents Folders" can sync. */
const SYNCABLE = new Set(['Desktop', 'Documents']);
/** iCloud Drive's own folders. */
const ICLOUD_PATHS = [path.join('Library', 'Mobile Documents'), path.join('Library', 'CloudStorage', 'iCloud Drive')];
/** The extended attribute macOS puts on a folder iCloud Drive manages, with "CloudDocs" in its value. */
const ICLOUD_ATTRIBUTE = 'com.apple.file-provider-domain-id';

/** The folder a first start proposes when it exists: outside every protected and synced folder. */
export const PREFERRED_ROOT = 'Developer';

/**
 * The System Settings pane Bulbboard opens, with `open`. Fixed: nothing from a request goes into it.
 * Files and Folders only, never Full Disk Access (NO_FULL_DISK_ACCESS says why).
 */
export const PRIVACY_PANES = {
  files: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
} as const;
export type PrivacyPane = keyof typeof PRIVACY_PANES;

/**
 * The Notifications pane of System Settings, which Health's tile for a denied Mac app opens. Fixed like
 * PRIVACY_PANES. The identifier is the System Settings extension of macOS 13 and later (the app's
 * LSMinimumSystemVersion is 13.0); Apple does not document it, community lists of the panes' URLs do:
 * github.com/jaywcjlove/SystemSettings-URLs-macOS and github.com/bvanpeski/SystemPreferences (macos_preferencepanes-Ventura.md).
 */
export const NOTIFICATIONS_PANE = 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';

/**
 * Why Bulbboard never opens or advises Full Disk Access: it is granted to a whole program, and given
 * to node it covers every Node script on the Mac. Files and Folders covers one folder; a folder macOS
 * does not guard needs neither.
 */
export const NO_FULL_DISK_ACCESS =
  'Bulbboard never opens Full Disk Access: it lets a program read every file on this Mac, and given to node it ' +
  'covers every Node script you run, not just this folder. Use Files and Folders for the one folder, or keep repos ' +
  'outside Documents, Desktop, Downloads and iCloud Drive, for example in ~/Developer, where macOS asks no permission.';

/** One paragraph for the setup guide, npm run setup and the checkup. */
export const FOLDER_ADVICE =
  'macOS asks every app separately for Desktop, Documents and Downloads, and a Claude Code update can lose that ' +
  'permission: sessions there then stop with "Operation not permitted" until you switch it off and on again in ' +
  'System Settings. iCloud Drive can also replace files there with cloud placeholders (Optimize Mac Storage), ' +
  'which git, npm and Claude Code then wait to download. A folder of its own, such as ~/Developer or ~/code, has ' +
  'neither problem: no macOS permission to lose and no files moved to the cloud. Bulbboard never moves anything; ' +
  'if you move a repo, do it while no session runs in it, then change Repo folders.';

/** Added to a failure Claude Code reported with EPERM. */
export const ACCESS_HINT =
  'macOS did not let Claude Code into this folder (Privacy & Security, Files and Folders), which usually follows a ' +
  'Claude Code update. The Inbox on Bulbboard\'s page shows how to fix it.';

/** How Claude Code and the shell report macOS refusing a folder. */
export const ACCESS_DENIED = /\bEPERM\b|Operation not permitted/i;

export interface FolderRisk {
  path: string;
  /** The protected folder it lies in, as ~/Documents; null outside them. */
  protectedBy: string | null;
  /** Synced by iCloud Drive, so its files may be moved to the cloud. */
  icloud: boolean;
}

export type FolderKind = 'protected' | 'icloud' | 'plain';

const inside = (dir: string, parent: string) => dir === parent || dir.startsWith(`${parent}/`);

/**
 * Where a folder lies. `real` is its resolved path (a link from ~/code into ~/Documents counts as
 * ~/Documents); `icloudDirs` are folders known to be synced by iCloud Drive.
 */
export function folderRisk(dir: string, home: string, icloudDirs: readonly string[] = [], real: string = dir): FolderRisk {
  const where = path.resolve(real);
  const top = PROTECTED_FOLDERS.find((f) => inside(where, path.join(home, f)));
  return {
    path: dir,
    protectedBy: top ? `~/${top}` : null,
    icloud: ICLOUD_PATHS.some((p) => inside(where, path.join(home, p))) || icloudDirs.some((d) => inside(where, d)),
  };
}

/** Protected wins: it is what stops sessions; iCloud only slows them. */
export function folderKind(risk: FolderRisk): FolderKind {
  return risk.protectedBy ? 'protected' : risk.icloud ? 'icloud' : 'plain';
}

/** A few words on why a folder is a poor place for repos, or null for a plain one. */
export function riskNote(risk: FolderRisk): string | null {
  if (risk.protectedBy && risk.icloud) return `in ${risk.protectedBy}: macOS asks each app for permission, and iCloud syncs it`;
  if (risk.protectedBy) return `in ${risk.protectedBy}: macOS asks each app for permission`;
  if (risk.icloud) return 'in iCloud Drive: files may be moved to the cloud';
  return null;
}

/** Runs a command and gives its exit code and output; install.ts's exec and run.ts's runner both fit. */
export type Exec = (command: string, args: string[]) => Promise<{ code: number | null; stdout: string }>;

/**
 * Reads where each folder lies. Only metadata: the resolved path, and the iCloud attribute of
 * ~/Desktop or ~/Documents when a folder is inside one. Off macOS every folder is plain.
 */
export async function readFolderRisks(dirs: string[], home: string, exec: Exec, platform: string = process.platform): Promise<FolderRisk[]> {
  if (platform !== 'darwin') return dirs.map((d) => ({ path: d, protectedBy: null, icloud: false }));
  // Both resolved, so a home or a folder reached through a link (/var is /private/var) still match.
  const realHome = await realpath(home).catch(() => home);
  const reals = await Promise.all(dirs.map((d) => realpath(d).catch(() => d)));
  const tops = new Set<string>();
  for (const real of reals) {
    const top = PROTECTED_FOLDERS.find((f) => SYNCABLE.has(f) && inside(path.resolve(real), path.join(realHome, f)));
    if (top) tops.add(path.join(realHome, top));
  }
  const icloudDirs: string[] = [];
  for (const top of tops) {
    const read = await exec('xattr', ['-p', ICLOUD_ATTRIBUTE, top]).catch(() => null);
    if (read?.code === 0 && read.stdout.includes('CloudDocs')) icloudDirs.push(top);
  }
  return dirs.map((d, i) => folderRisk(d, realHome, icloudDirs, reals[i]));
}

/**
 * The repo folders a first start proposes: ~/Developer alone when it exists, else `otherwise` (the
 * folders each caller found as before).
 */
export function proposeRoots(home: string, existing: readonly string[], otherwise: string[]): string[] {
  const preferred = path.join(home, PREFERRED_ROOT);
  return existing.includes(preferred) ? [preferred] : otherwise;
}

// ---------- Claude Code's job files: ~/.claude/jobs/<id>/state.json ----------

/**
 * What Bulbboard reads from a job file. The files under ~/.claude/jobs are "not a stable interface"
 * (Claude Code's agent view docs), so a missing or renamed field is null (or empty) here, and callers
 * take what `claude agents --json` documents (`state`, `name`, `cwd`, `sessionId`) from there. Only
 * what --json lacks is needed from the file: `detail`, `tempo`, `inFlight`, `resumeSessionId`, the times.
 */
export interface JobState {
  id: string;
  /** "running", "working", "blocked", "done", "failed", "stopped", …; null when the file names none. */
  state: string | null;
  /** For a failed start, why: "exit 1 before init" and the error, an EPERM on the folder among them. */
  detail: string;
  /** "active" while the model answers, "idle" between turns, "blocked" while it waits on a person. */
  tempo: string | null;
  /** What Claude Code says it needs from a person, for example "open this session to continue setup" (a startup dialog); null when it says nothing. */
  needs: string | null;
  /** Tasks the session started that still run (a shell command in the background, a monitor), by kind such as "local_bash". */
  inFlight: { tasks: number; kinds: string[] } | null;
  sessionId: string | null;
  /** The conversation it continues: resumeSessionId, else sessionId. */
  conversation: string | null;
  name: string | null;
  cwd: string | null;
  cliVersion: string | null;
  createdAt: number | null;
  updatedAt: number | null;
}

const JOB_ID = /^[0-9a-f]{8}$/;

export function parseJobState(id: string, text: string): JobState | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const time = (v: unknown) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? Date.parse(v) : null);
  const inFlight = isRecord(raw.inFlight) ? raw.inFlight : null;
  return {
    id,
    state: str(raw.state),
    detail: typeof raw.detail === 'string' ? raw.detail : '',
    tempo: str(raw.tempo),
    needs: str(raw.needs),
    inFlight: inFlight
      ? {
          tasks: typeof inFlight.tasks === 'number' ? inFlight.tasks : 0,
          kinds: Array.isArray(inFlight.kinds) ? inFlight.kinds.filter((k): k is string => typeof k === 'string') : [],
        }
      : null,
    sessionId: str(raw.sessionId),
    conversation: str(raw.resumeSessionId) ?? str(raw.sessionId),
    name: str(raw.name),
    cwd: str(raw.cwd),
    cliVersion: str(raw.cliVersion),
    createdAt: time(raw.createdAt),
    updatedAt: time(raw.updatedAt),
  };
}

/** What a job file's `needs` says while a session stands on one of Claude Code's startup dialogs (a repo's .mcp.json to approve, say). */
export const STARTUP_NEEDS = 'open this session to continue setup';

/**
 * A session stuck on a startup dialog: its job file asks a person to open it, and has not ended. Only a
 * person answers that screen; its --json entry can say stopped (no process id yet), which it is not.
 */
export function startupDialog(job: JobState | null): job is JobState & { needs: string } {
  return job !== null && job.needs?.trim().toLowerCase() === STARTUP_NEEDS && !(job.state !== null && ENDED.has(job.state));
}

/** A start macOS refused: the job failed, and its detail names EPERM or "Operation not permitted". */
export function refusedStart(job: JobState): boolean {
  return job.state === 'failed' && ACCESS_DENIED.test(job.detail);
}

export async function readJob(jobsDir: string, id: string): Promise<JobState | null> {
  if (!JOB_ID.test(id)) return null;
  try {
    return parseJobState(id, await readFile(path.join(jobsDir, id, 'state.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Job files read once per change: a file is parsed again only when its size or modification time moved,
 * not on every listing. Many stopped sessions keep a job file each, and the session list is read every few seconds.
 */
export class JobFiles {
  #jobsDir: string;
  #cache = new Map<string, { mtimeMs: number; size: number; job: JobState | null }>();

  constructor(jobsDir: string) {
    this.#jobsDir = jobsDir;
  }

  /** The job file of `id`, as readJob gives it; null when there is none or it cannot be read. */
  async read(id: string): Promise<JobState | null> {
    if (!JOB_ID.test(id)) return null;
    let stamp: { mtimeMs: number; size: number };
    try {
      const { mtimeMs, size } = await stat(path.join(this.#jobsDir, id, 'state.json'));
      stamp = { mtimeMs, size };
    } catch {
      this.#cache.delete(id);
      return null;
    }
    let cached = this.#cache.get(id);
    if (!cached || cached.mtimeMs !== stamp.mtimeMs || cached.size !== stamp.size) {
      cached = { ...stamp, job: await readJob(this.#jobsDir, id) };
      this.#cache.set(id, cached);
    }
    return cached.job;
  }

  /** Forgets the files of jobs that are gone. */
  keepOnly(ids: ReadonlySet<string>): void {
    for (const id of [...this.#cache.keys()]) if (!ids.has(id)) this.#cache.delete(id);
  }
}

/**
 * Starts macOS refused that still stand: per conversation only its newest job counts, so a start that
 * worked afterwards (Try again, a wake) clears it, and one refused again keeps it.
 */
export function standingRefusals(jobs: JobState[], since: number, ignore: (job: JobState) => boolean = () => false): JobState[] {
  const newest = new Map<string, JobState>();
  for (const job of jobs) {
    if (ignore(job)) continue;
    const key = job.conversation ?? job.id;
    const known = newest.get(key);
    if (!known || (job.createdAt ?? 0) > (known.createdAt ?? 0)) newest.set(key, job);
  }
  return [...newest.values()].filter((j) => refusedStart(j) && (j.updatedAt ?? j.createdAt ?? 0) >= since).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

// ---------- has a background session started? ----------

/** States a job reaches only once its process is up, and ones that mean it ended. */
const READY = new Set(['running', 'working', 'blocked', 'idle', 'done', 'waiting']);
const ENDED = new Set(['failed', 'crashed', 'killed', 'error', 'stopped']);

export type StartCheck = { ok: true } | { ok: false; message: string; accessDenied: boolean; unconfirmed: boolean };

export interface StartTiming {
  /** How long to wait for the job to report ready. */
  limitMs: number;
  /** How long it must stay ready: a folder macOS refuses ends the process within a second. */
  settleMs: number;
  intervalMs: number;
}

export const START_TIMING: StartTiming = { limitMs: 30_000, settleMs: 2_000, intervalMs: 250 };

export interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * One reading of a starting session. `ended` names the state when `claude agents --json` or the job
 * file says it ended (either is enough: a start is never confirmed while one source says it failed);
 * `state` is the one --json lists, else the job file's; `detail` is the job file's, --json has none.
 */
export interface StartReading {
  state: string | null;
  ended?: string | null;
  detail: string;
}

/**
 * Waits until a background session that was just started has come up and stayed up: a failed start
 * says why (an EPERM among them), and one that never reports ready within the limit is unconfirmed.
 */
export async function waitForStart(read: () => Promise<StartReading | null>, timing: StartTiming = START_TIMING, clock: Clock = realClock): Promise<StartCheck> {
  const end = clock.now() + timing.limitMs;
  let readySince: number | null = null;
  for (;;) {
    const job = await read();
    const ended = job ? (job.ended ?? (job.state && ENDED.has(job.state) ? job.state : null)) : null;
    if (job && ended) {
      const why = job.detail.trim() || ended;
      const denied = ACCESS_DENIED.test(why);
      return { ok: false, message: `It ended while starting (${why}).${denied ? ` ${ACCESS_HINT}` : ''}`, accessDenied: denied, unconfirmed: false };
    }
    const now = clock.now();
    if (job?.state && READY.has(job.state)) {
      readySince ??= now;
      if (now - readySince >= timing.settleMs) return { ok: true };
    } else readySince = null;
    if (now >= end) {
      return { ok: false, message: `It did not report ready within ${Math.round(timing.limitMs / 1000)} seconds.`, accessDenied: false, unconfirmed: true };
    }
    await clock.sleep(timing.intervalMs);
  }
}

// ---------- the watch: refused starts, and a check after each Claude Code update ----------

/** The session the check after an update starts, without a task, and removes again. */
export const PROBE_NAME = 'bulbboard-access-check';
/** Refused starts older than this are no longer shown. */
const REFUSAL_MAX_AGE_MS = 7 * 86_400_000;

export interface AccessProbe {
  version: string;
  folder: string;
  at: number;
  /** null when it could not tell: no repo in a protected folder, or the folder is not trusted yet. */
  ok: boolean | null;
  detail: string;
}

export interface RefusedStart {
  id: string;
  name: string;
  cwd: string;
  sessionId: string | null;
  detail: string;
  at: number | null;
}

export interface AccessView {
  refused: RefusedStart[];
  /** The latest check after an update; the page warns only when it failed. */
  probe: AccessProbe | null;
  /** The Claude Code version last seen, and when it last changed. */
  version: string | null;
  updatedAt: number | null;
}

interface Saved {
  version: string | null;
  updatedAt: number | null;
  probe: AccessProbe | null;
}

export interface AccessWatchOptions {
  jobsDir: string;
  /** Where the last seen version and the latest check are kept. */
  file: string;
  home: string;
  /** Scanned repo folders, null before the first scan: the check starts in the first protected one. */
  folders: () => string[] | null;
  /** `claude --bg -n <name>` without a task in the folder; reserved, so it does not count toward the cap. */
  start: (cwd: string, name: string) => Promise<{ ok: boolean; id?: string; message: string; code?: string }>;
  /** `claude rm <id>`. */
  remove: (id: string) => Promise<void>;
  /**
   * The state `claude agents --json --all` lists for a background session (documented: working,
   * blocked, done, failed, stopped); null when it is not listed or the list could not be read. Left
   * out, only the job file is read.
   */
  listedState?: (id: string) => Promise<string | null>;
  timing?: StartTiming;
  clock?: Clock;
  log?: (line: string) => void;
  /** How the file is written; tests replace it with one that lands late. */
  write?: Write;
}

/** Version strings such as "2.1.322 (Claude Code)" down to 2.1.322. */
export function versionOf(text: string | null): string | null {
  return text ? (/\d+\.\d+\.\d+/.exec(text)?.[0] ?? null) : null;
}

export class AccessWatch {
  #options: AccessWatchOptions;
  #saved: Saved = { version: null, updatedAt: null, probe: null };
  #refused: JobState[] = [];
  #files: JobFiles;
  #probing: Promise<AccessProbe | null> | null = null;
  /** Saves one at a time, each with the state as it is then, so an older state never lands last. */
  #saves = serial();

  private constructor(options: AccessWatchOptions) {
    this.#options = options;
    this.#files = new JobFiles(options.jobsDir);
  }

  static async load(options: AccessWatchOptions): Promise<AccessWatch> {
    const watch = new AccessWatch(options);
    try {
      const raw: unknown = JSON.parse(await readFile(options.file, 'utf8'));
      if (isRecord(raw)) {
        watch.#saved = {
          version: str(raw.version),
          updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : null,
          probe: isRecord(raw.probe) && typeof raw.probe.version === 'string' ? (raw.probe as unknown as AccessProbe) : null,
        };
      }
    } catch {
      // Nothing saved yet.
    }
    return watch;
  }

  get #clock(): Clock {
    return this.#options.clock ?? realClock;
  }

  /** Reads the job files again (only the ones that changed) for starts macOS refused. */
  async refresh(): Promise<void> {
    let ids: string[];
    try {
      ids = (await readdir(this.#options.jobsDir)).filter((id) => JOB_ID.test(id));
    } catch {
      ids = [];
    }
    const jobs: JobState[] = [];
    for (const id of ids) {
      const job = await this.#files.read(id);
      if (job) jobs.push(job);
    }
    this.#files.keepOnly(new Set(ids));
    this.#refused = standingRefusals(jobs, this.#clock.now() - REFUSAL_MAX_AGE_MS, (j) => j.name === PROBE_NAME);
  }

  /**
   * Waits until a just-started session is up, or says why it is not: its state from `claude agents
   * --json` (the job file's while --json does not list it), why it failed from the job file.
   */
  waitForStart(id: string): Promise<StartCheck> {
    return waitForStart(() => this.#startReading(id), this.#options.timing, this.#clock);
  }

  async #startReading(id: string): Promise<StartReading> {
    const listing = this.#options.listedState?.(id).catch(() => null) ?? Promise.resolve(null);
    const [listed, job] = await Promise.all([listing, readJob(this.#options.jobsDir, id)]);
    const ended = [listed, job?.state ?? null].find((state) => state !== null && ENDED.has(state)) ?? null;
    return { state: listed ?? job?.state ?? null, ended, detail: job?.detail ?? '' };
  }

  /**
   * Called with every `claude --version` reading. The first one is only remembered; a different one
   * later is an update, checked once.
   */
  async versionSeen(text: string | null): Promise<void> {
    const version = versionOf(text);
    if (!version || version === this.#saved.version) return;
    if (this.#saved.version === null) {
      await this.#save({ ...this.#saved, version });
      return;
    }
    if (this.#options.folders() === null) return; // Repos not scanned yet: the next reading tries again.
    const probe = await this.check(version);
    if (probe) await this.#save({ version, updatedAt: this.#clock.now(), probe });
  }

  /** Runs the check again when the last one failed (Try again); null when there is nothing to check. */
  async recheck(): Promise<AccessProbe | null> {
    const last = this.#saved.probe;
    if (!last || last.ok !== false) return null;
    const probe = await this.check(last.version);
    if (probe) await this.#save({ ...this.#saved, probe });
    return probe;
  }

  /**
   * Starts a session without a task (no model call) in the first repo inside a protected folder,
   * waits until it is up or has failed, and removes it again. One at a time.
   */
  check(version: string): Promise<AccessProbe | null> {
    this.#probing ??= this.#check(version).finally(() => (this.#probing = null));
    return this.#probing;
  }

  async #check(version: string): Promise<AccessProbe | null> {
    const folders = this.#options.folders();
    if (folders === null) return null;
    const at = this.#clock.now();
    const folder = folders.find((f) => folderKind(folderRisk(f, this.#options.home)) !== 'plain');
    if (!folder) return { version, folder: '', at, ok: null, detail: 'No repo lies in a folder macOS protects, so there is nothing to check.' };
    const started = await this.#options.start(folder, PROBE_NAME);
    if (!started.ok || !started.id) {
      const denied = ACCESS_DENIED.test(started.message);
      this.#options.log?.(`Access check after the update to Claude Code ${version} could not start in ${folder}: ${started.message}`);
      return { version, folder, at, ok: denied ? false : null, detail: started.message };
    }
    const result = await this.waitForStart(started.id);
    await this.#options.remove(started.id).catch(() => {});
    this.#options.log?.(`Access check after the update to Claude Code ${version} in ${folder}: ${result.ok ? 'ok' : result.message}`);
    if (result.ok) return { version, folder, at, ok: true, detail: 'A new session started there.' };
    return { version, folder, at, ok: result.accessDenied ? false : null, detail: result.message };
  }

  async #save(saved: Saved): Promise<void> {
    this.#saved = saved;
    await this.#saves(() => (this.#options.write ?? writeAtomically)(this.#options.file, `${JSON.stringify(this.#saved, null, 2)}\n`)).catch((err) =>
      this.#options.log?.(`Could not save ${this.#options.file}: ${(err as Error).message}`),
    );
  }

  view(): AccessView {
    return {
      refused: this.#refused.map((j) => ({
        id: j.id,
        name: j.name ?? j.id,
        cwd: j.cwd ?? '',
        sessionId: j.conversation,
        detail: j.detail,
        at: j.updatedAt ?? j.createdAt,
      })),
      probe: this.#saved.probe,
      version: this.#saved.version,
      updatedAt: this.#saved.updatedAt,
    };
  }
}
