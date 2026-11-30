// What only Bulbboard can notice under WSL, said on Health and in the checkup (docs: docs/install.md, WSL).
// WSL 2 runs the Linux code path (src/platform/linux.ts); two of its habits would hurt there: it stops an
// idle machine, and /mnt/<drive> keeps no Linux file modes. Nothing here changes a file, on either side.
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { isWsl } from './platform/linux.ts';
import type { PlatformDeps } from './platform/types.ts';

/**
 * The idle shutdown. instanceIdleTimeout is documented under [general] (default 15000 ms, -1 turns it off),
 * vmIdleTimeout under [wsl2] (default 60000 ms, Windows 11 only); the WSL maintainers say both are needed
 * (github.com/microsoft/WSL/issues/13291), and systemd services do not keep an instance alive (Microsoft
 * Learn, wsl/systemd). Sources: learn.microsoft.com/windows/wsl/wsl-config, read 2026-11-14.
 */
export const WSL_IDLE_ADVICE =
  'Running under WSL: WSL stops an idle distribution about 15 seconds after its last process, systemd services do not prevent it, and Bulbboard stops with it. ' +
  'On the Windows side, add to %UserProfile%\\.wslconfig: [general] instanceIdleTimeout=-1 and [wsl2] vmIdleTimeout=-1 (the second needs Windows 11), ' +
  'then run wsl --shutdown once. A wsl.exe session must stay open as well, for example wsl.exe -d <your distribution> --exec sleep infinity. Bulbboard writes no Windows file.';

/** What to do about a folder on a Windows drive; the folders themselves are named in front of it. */
export const WSL_FILES_ADVICE =
  'chmod does not work there unless the drive is mounted with the metadata option, so the token file is not kept at mode 600. ' +
  'Keep both on the Linux file system (ext4, under your home folder in WSL).';

export interface WslNotes {
  /** Always set under WSL: the idle shutdown and the settings that stop it. */
  idle: string;
  /** Set when Bulbboard's folder or the clone lies on a Windows drive. */
  files: string | null;
}

/** Whether `file` lies on a Windows drive WSL mounts: /mnt/c, /mnt/d, … (one letter). */
export function onWindowsDrive(file: string): boolean {
  return /^\/mnt\/[a-z](\/|$)/i.test(path.posix.normalize(file));
}

const realOrSame = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

/**
 * The notes for this machine, or null when it is not WSL. `dirs` are Bulbboard's folder (BULBBOARD_HOME,
 * or ~/.config/bulbboard) and the clone; each is checked as written and where its links lead.
 */
export function wslNotes(
  deps: Pick<PlatformDeps, 'env' | 'readText'>,
  dirs: { bulbboardHome: string; clone: string },
  realpath: (file: string) => string = realOrSame,
): WslNotes | null {
  if (!isWsl(deps)) return null;
  const where = (label: string, dir: string): string | null => {
    const real = realpath(dir);
    if (!onWindowsDrive(dir) && !onWindowsDrive(real)) return null;
    return `${label} ${dir}${real === dir ? '' : ` (${real})`}`;
  };
  const on = [where("Bulbboard's folder", dirs.bulbboardHome), where('The clone', dirs.clone)].filter((x): x is string => x !== null);
  return { idle: WSL_IDLE_ADVICE, files: on.length ? `${on.join(' and ')} lies on a Windows drive (/mnt/<drive>). ${WSL_FILES_ADVICE}` : null };
}

/** The lines `bulbboard checkup` prints. */
export function wslLines(notes: WslNotes | null | undefined): string[] {
  return notes ? [`WARN  WSL: ${notes.idle}`, ...(notes.files ? [`WARN  WSL files: ${notes.files}`] : [])] : [];
}
