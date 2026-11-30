// A system Bulbboard has no implementation for yet: every answer says so, and nothing is written or run.
// Before this, Start at login wrote a LaunchAgent and said it worked, and the test notification said
// "Sent"; now the toggle is off with this reason, and the test says nothing went out and why.
import type { KeepAwakeHold, Platform } from './types.ts';
import { CLI } from '../brand.ts';

const NAMES: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', win32: 'Windows', freebsd: 'FreeBSD', openbsd: 'OpenBSD' };

/** The system's name as people say it. */
export const systemName = (os: NodeJS.Platform): string => NAMES[os] ?? os;

/** What opening the page answers where no browser can be opened: the printed link always works. */
export const noOpener = (why: string): string => `${why} Open the link Bulbboard printed in your browser (${CLI} url prints it again).`;

/** Keep awake where nothing can hold sleep off: says why, and runs nothing. */
export const noKeepAwake = (tool: string, why: string): KeepAwakeHold => ({
  tool,
  unavailable: why,
  command: () => {
    throw new Error(`Keep awake is not available: ${why}`);
  },
});

export function unsupportedPlatform(os: NodeJS.Platform): Platform {
  const name = systemName(os);
  return {
    os,
    openFile: async () => noOpener(`Bulbboard cannot open a browser on ${name} yet.`),
    notify: async () => ({ sent: false, why: `Bulbboard cannot show notifications on ${name} yet.` }),
    notifyHelp: '',
    appNotifications: null,
    startAtLogin: null,
    noStartAtLogin: `Start at login is not available on ${name} yet.`,
    keepAwake: noKeepAwake('the sleep inhibitor', `Keep awake is not available on ${name} yet.`),
    region: async () => null,
  };
}
