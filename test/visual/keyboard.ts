// Before npm run test:visual starts a browser: Tab in Playwright's WebKit on a Mac goes to buttons and links only
// when macOS's Keyboard navigation is on (AppleKeyboardUIMode with bit 2, System Settings, Keyboard), as in Safari.
// It is off on a new Mac and on CI's runner, where Tab went from a field past the Save button and the keyboard
// specs failed (queue-edit, task-edit); on a Mac where it is on they passed. So the run turns it on for
// Playwright's WebKit alone (its own preferences, org.webkit.Playwright), never for the Mac, and puts back what
// was there when the run ends.
import { execFileSync } from 'node:child_process';

/** Playwright's WebKit app: the domain its preferences are read from before the Mac's own. */
export const DOMAIN = 'org.webkit.Playwright';
const KEY = 'AppleKeyboardUIMode';

export interface Defaults {
  read: () => string | null;
  write: (value: number) => void;
  remove: () => void;
}

const defaults: Defaults = {
  read: () => {
    try {
      return execFileSync('defaults', ['read', DOMAIN, KEY], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      return null;
    }
  },
  write: (value) => execFileSync('defaults', ['write', DOMAIN, KEY, '-int', String(value)], { stdio: 'ignore' }),
  remove: () => execFileSync('defaults', ['delete', DOMAIN, KEY], { stdio: 'ignore' }),
};

/** Turns Keyboard navigation on for Playwright's WebKit; returns what puts the value before back. */
export function tabToEveryControl(d: Defaults = defaults): () => void {
  const before = d.read();
  d.write(2);
  return () => {
    if (before === null) d.remove();
    else d.write(Number(before));
  };
}

/** Playwright's globalSetup (playwright.config.ts): its return value is the teardown. */
export default function globalSetup(): (() => void) | undefined {
  if (process.platform !== 'darwin') return undefined;
  return tabToEveryControl();
}
