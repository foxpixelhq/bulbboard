// The platform layer: platformFor(os) gives the implementation for one operating system, built on the
// real machine or on the fakes a test passes. Callers take the os as a parameter (process.platform by
// default), as capacity and notify did before, so a test chooses which one it gets.
import { execFile, spawn } from 'node:child_process';
import { accessSync, constants, lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { appSocketPath, askApp } from '../appChannel.ts';
import { run } from '../run.ts';
import { childEnv } from '../sessionEnv.ts';
import { darwinPlatform } from './darwin.ts';
import { linuxPlatform } from './linux.ts';
import type { Launch, Platform, PlatformDeps } from './types.ts';
import { unsupportedPlatform } from './unsupported.ts';

export type { LoginState, LoginTarget, Notice, Platform, PlatformDeps, Sent, StartAtLogin } from './types.ts';

const canRun = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The first `program` on PATH that can run, by absolute path; PATH entries that are not absolute are skipped. */
export function whichIn(env: NodeJS.ProcessEnv, program: string, runnable: (file: string) => boolean = canRun): string | null {
  for (const dir of (env.PATH ?? '').split(path.delimiter)) {
    if (dir !== '' && path.isAbsolute(dir) && runnable(path.join(dir, program))) return path.join(dir, program);
  }
  return null;
}

/** Starts `command` in its own process group with no stdio, and lets it run on after `graceMs`. */
const launch: Launch = (command, args, graceMs) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', env: childEnv(process.env) });
    const timer = setTimeout(() => {
      child.unref();
      resolve({ code: null, spawnError: null });
    }, graceMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, spawnError: err.message });
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, spawnError: null });
    });
  });

/** The real machine, for whatever a caller does not pass. */
export function machineDeps(env: NodeJS.ProcessEnv = process.env): PlatformDeps {
  return {
    run,
    notifyExec: (file, args, options) => {
      execFile(file, args, options, () => {});
    },
    detach: (command, args) =>
      void spawn(command, args, { detached: true, stdio: 'ignore', env: childEnv(process.env) })
        .on('error', (err) => console.error(`Could not run ${command}: ${err.message}`))
        .unref(),
    launch,
    appNotice: (line) => askApp(appSocketPath(env), line),
    env,
    home: homedir(),
    uid: process.getuid?.() ?? 501,
    which: (program) => whichIn(env, program),
    readText: (file) => {
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    },
    exists: (file) => {
      try {
        lstatSync(file);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** The platform for `os`; `deps` replaces parts of the real machine (tests replace all of it). */
export function platformFor(os: NodeJS.Platform = process.platform, deps: Partial<PlatformDeps> = {}): Platform {
  const full = (): PlatformDeps => ({ ...machineDeps(deps.env), ...deps });
  if (os === 'darwin') return darwinPlatform(full());
  if (os === 'linux') return linuxPlatform(full());
  return unsupportedPlatform(os);
}
