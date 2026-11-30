// Fakes for the platform layer (src/platform/): every command, detach, launch and notification is only
// written down, and HOME is a temp folder. Nothing here runs launchctl, systemctl, open, xdg-open or
// notify-send, or touches the real LaunchAgents, ~/.claude or ~/.config/bulbboard.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { PlatformDeps } from '../src/platform/types.ts';
import type { RunResult } from '../src/run.ts';
import { result, scratch } from './helpers.ts';

export interface Recorded {
  /** Each command as one line: `run launchctl print gui/501/…`, `detach …`, `launch …`, `notify …`. */
  calls: string[];
  /** The environment each notification got, in order. */
  notifyEnv: NodeJS.ProcessEnv[];
  /** The argv of each command, as arrays. */
  argv: string[][];
}

export interface FakeOptions {
  /** The answer to a command run through `run`, by its line (`launchctl print …`); exit 0 and no output otherwise. */
  answers?: Record<string, Partial<RunResult>>;
  /** An answer by command, for the commands whose line is long (osascript's script); `answers` wins. */
  answer?: (command: string, args: string[]) => Partial<RunResult> | undefined;
  /** Programs on PATH, by name: their absolute path. */
  programs?: Record<string, string>;
  /** Files to read, such as /proc/version. */
  texts?: Record<string, string>;
  /** Paths outside the temp HOME that exist (/run/systemd/system). */
  paths?: string[];
  /** What launch answers: exit code, or null while it runs on. */
  launched?: { code: number | null; spawnError: string | null };
  env?: NodeJS.ProcessEnv;
}

export function fakeMachine(options: FakeOptions = {}): { deps: PlatformDeps; home: string; recorded: Recorded } {
  // Removed when the test file's process ends (test/helpers.ts).
  const home = scratch(null, 'platform');
  const recorded: Recorded = { calls: [], notifyEnv: [], argv: [] };
  const line = (command: string, args: string[]) => [command, ...args].join(' ');
  const deps: PlatformDeps = {
    run: async (command, args) => {
      recorded.calls.push(`run ${line(command, args)}`);
      recorded.argv.push([command, ...args]);
      return result(options.answers?.[line(command, args)] ?? options.answer?.(command, args) ?? {});
    },
    notifyExec: (file, args, { env }) => {
      recorded.calls.push(`notify ${line(file, args)}`);
      recorded.argv.push([file, ...args]);
      recorded.notifyEnv.push(env);
    },
    detach: (command, args) => {
      recorded.calls.push(`detach ${line(command, args)}`);
      recorded.argv.push([command, ...args]);
    },
    launch: async (command, args) => {
      recorded.calls.push(`launch ${line(command, args)}`);
      recorded.argv.push([command, ...args]);
      return options.launched ?? { code: 0, spawnError: null };
    },
    env: options.env ?? { PATH: '/usr/bin:/bin', BULBBOARD_HOME: path.join(home, '.config', 'bulbboard') },
    home,
    uid: 501,
    which: (program) => options.programs?.[program] ?? null,
    readText: (file) => options.texts?.[file] ?? null,
    exists: (file) => (file.startsWith(home) ? existsSync(file) : (options.paths ?? []).includes(file)),
  };
  return { deps, home, recorded };
}
