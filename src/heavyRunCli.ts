// `bulbboard heavy-run`: the queue of src/heavyRun.ts on the real Mac, without a server. It reads the
// settings file at each try, the memory as Adapt to the Mac reads it, and the session it was started in.
import { freemem, homedir, totalmem } from 'node:os';
import path from 'node:path';
import { readMemory } from './capacity.ts';
import { claudeConfigDir } from './claudeConfig.ts';
import {
  EXIT,
  HEAVY_USAGE,
  HELD_ENV,
  type QueueDeps,
  SESSION_ENV,
  SESSION_ID,
  UnsafeLock,
  alive,
  commandEnv,
  heldBy,
  parseHeavyArgs,
  parseParents,
  type Timer,
  runCommand,
  sessionGone,
  slotFolder,
  takeAll,
  takeSlot,
} from './heavyRun.ts';
import { appPaths } from './paths.ts';
import { lockOpenFlags } from './platform/fileLock.ts';
import { run } from './run.ts';
import { SettingsStore } from './settings.ts';

/** How long the memory reading may take before slot 1 is all a run gets. */
const MEMORY_TIMEOUT_MS = 5_000;

/** What the tests replace: stderr, and process.execve (which a test cannot let replace its own process). */
export interface CliIo {
  note?: (line: string) => void;
  execve?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void;
  /** The timer of the command's time limit; a test fires it by hand. */
  timer?: Timer;
}

/** The slot folder in the data folder `dir` (docs/cli.md, Heavy runs). */
export const heavyRunDir = (dir: string) => path.join(dir, 'heavy-run');

/**
 * Runs `bulbboard heavy-run <words>` and gives its exit code. `binPath` is bin/bulbboard.mjs: in a session,
 * heavy-run runs itself again through it once (process.execve, the same process) with the session id in
 * its arguments and environment, which is how the leftovers clean-up knows it (src/leftovers.ts).
 */
export async function heavyRunCli(words: string[], binPath: string, env: NodeJS.ProcessEnv = process.env, io: CliIo = {}): Promise<number> {
  const note = io.note ?? ((line: string) => process.stderr.write(`${line}\n`));
  const execve = io.execve ?? (typeof process.execve === 'function' ? (file: string, args: string[], e: NodeJS.ProcessEnv) => process.execve!(file, args, e) : undefined);
  const parsed = parseHeavyArgs(words);
  if (typeof parsed === 'string') {
    note(`${parsed}\n${HEAVY_USAGE}`);
    return EXIT.usage;
  }
  // Under a heavy run already (a test script that calls heavy-run again): its slot is this one's, while
  // the heavy-run that holds it is one of this process's ancestors. Any other mark queues as usual.
  if (env[HELD_ENV]) {
    const table = await run('ps', ['-A', '-o', 'pid=,ppid='], { timeoutMs: MEMORY_TIMEOUT_MS, env: { LC_ALL: 'C' } }).catch(() => null);
    if (heldBy(env[HELD_ENV], process.pid, parseParents(table?.stdout ?? ''))) return runCommand(parsed.command, parsed.args, env, note, { ownGroup: false });
    note(`heavy-run: ${HELD_ENV} names no heavy run this one runs under; it waits for a slot like any other.`);
    env = { ...env };
    delete env[HELD_ENV];
  }

  const flags = lockOpenFlags(process.platform);
  if (!flags) {
    note(`heavy-run: not available on ${process.platform} yet (it needs file locks taken by open); run the command directly.`);
    return EXIT.failed;
  }
  const inSession = env.CLAUDE_CODE_SESSION_ID && SESSION_ID.test(env.CLAUDE_CODE_SESSION_ID) ? env.CLAUDE_CODE_SESSION_ID : null;
  if (parsed.session === null && inSession && typeof execve === 'function') {
    const again = ['heavy-run', `--session=${inSession}`, ...(parsed.exclusive ? ['--exclusive'] : []), '--', parsed.command, ...parsed.args];
    try {
      execve(process.execPath, [process.execPath, ...process.execArgv, binPath, ...again], { ...env, [SESSION_ENV]: inSession });
    } catch (err) {
      const why = (err as NodeJS.ErrnoException).code ?? (err as Error).message;
      note(`heavy-run: nothing was run: it could not run itself again with its session id (${why}).`);
      return EXIT.failed;
    }
  }
  if (parsed.session !== null && (!SESSION_ID.test(parsed.session) || env[SESSION_ENV] !== parsed.session)) {
    note(`heavy-run sets --session itself; leave it out.\n${HEAVY_USAGE}`);
    return EXIT.usage;
  }
  const sessionId = parsed.session ?? inSession;
  const claudePid = /^[1-9]\d*$/.test(env.CLAUDE_PID ?? '') ? Number(env.CLAUDE_PID) : null;
  const claudeDir = claudeConfigDir(env, homedir());
  const paths = appPaths(env);
  const dir = heavyRunDir(paths.dir);
  const uid = process.getuid?.() ?? -1;

  const deps: QueueDeps = {
    dir,
    uid,
    flags,
    limits: async () => {
      const settings = await SettingsStore.load(paths.settings, env);
      return { slots: settings.get('heavyRunSlots'), adaptToMac: settings.get('adaptToMac') === 'on', minFreeMemoryPercent: settings.get('minFreeMemoryPercent') };
    },
    memory: () => readMemory({ run, timeoutMs: MEMORY_TIMEOUT_MS, platform: process.platform, totalmem, freemem }),
    sessionGone: async () => (sessionId ? sessionGone(sessionId, claudePid, claudeDir, alive) : null),
    now: Date.now,
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    note,
  };
  let taken: Awaited<ReturnType<typeof takeSlot>>;
  try {
    slotFolder(dir, uid);
    taken = await (parsed.exclusive ? takeAll : takeSlot)(deps);
  } catch (err) {
    if (!(err instanceof UnsafeLock) && !(err as NodeJS.ErrnoException).code) throw err;
    note(`heavy-run: nothing was run: ${(err as Error).message}`);
    return EXIT.failed;
  }
  if (!taken.ok) {
    note(`heavy-run: nothing was run: ${taken.why}.`);
    return EXIT.failed;
  }
  try {
    // The limit is read now, once the slot is held: a change made while the run waited applies to it.
    const minutes = (await SettingsStore.load(paths.settings, env)).get('heavyRunLimitMinutes');
    const limitMs = minutes > 0 ? minutes * 60_000 : undefined;
    taken.held.mark({ pid: process.pid, cwd: process.cwd(), command: [parsed.command, ...parsed.args].join(' ').slice(0, 200) });
    return await runCommand(parsed.command, parsed.args, commandEnv(env, process.pid, taken.held.slots), note, { limitMs, timer: io.timer });
  } finally {
    taken.held.release();
  }
}
