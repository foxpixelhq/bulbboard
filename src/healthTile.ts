// Health's tiles that the server words itself (the page draws them as they come): the type, the law-research
// one and the one for a Mac app whose notifications macOS denied.
import type { AppNotifications } from './appChannel.ts';
import type { SandboxGate } from './lawResearch.ts';

/** A tile on Health that the server words (law research in src/state.ts lawResearch, the Mac app's notifications, a refused request, a changed configuration). */
export interface HealthTile {
  tone: 'bad' | 'warn';
  title: string;
  cause: string;
  /** The longer words, kept as the tile's tooltip: Health shows the cause alone (one sentence). */
  fix: string | null;
  /** A button on the tile: its label and the page action it runs. */
  action?: { label: string; name: string } | null;
  /** A state that passes by itself (a check running): Health shows it, the lamp does not count it. */
  passing?: true;
  /** The word beside the title when the tone's own (failed, needs you) does not say what the person does. */
  word?: string;
  /** Lines Health shows folded under the cause, as they are (what changed in Claude Code's configuration, src/configWatch.ts). */
  details?: string[];
  /** A tile that only informs: Health shows it, the lamp and the count do not count it. */
  informational?: true;
}

/**
 * Health's tile when the Bulbboard Mac app runs and macOS denied its notifications: they then go out through
 * Script Editor, with its icon. Only `denied` shows one; `undecided` (macOS asks by itself), an app that does not
 * say, no app and `allowed` show nothing. The button opens System Settings at Notifications (access.openNotifications).
 * The words for the denial come from the platform that has the app (Platform.appNotifications.denied), not from here.
 */
export function appNotificationsTile(state: AppNotifications, denied: { cause: string; fix: string }): HealthTile | null {
  if (state !== 'denied') return null;
  return { tone: 'warn', title: 'Notifications are off for the Bulbboard app', cause: denied.cause, fix: denied.fix, action: { label: 'Open Notifications', name: 'access.openNotifications' } };
}

/** Health's tile: why law research is off, or that its sandbox is being checked now. */
export function lawSandboxTile(gate: SandboxGate | null): HealthTile | null {
  if (gate?.state === 'blocked') {
    return { tone: 'bad', title: 'Law research is off', cause: 'The sandbox check failed, so duties are labelled unverified.', fix: `${gate.why[0]!.toUpperCase()}${gate.why.slice(1)}. Bulbboard checks again by itself when a research round is asked for, at most once a day, and after a Claude Code update.`,
      // Check again needs a version to check: without one there is nothing to run.
      action: gate.claude === null ? null : { label: 'Check again', name: 'reviews.lawCheck' },
    };
  }
  if (gate?.state === 'checking') {
    return { tone: 'warn', title: 'Checking the law-research sandbox', cause: 'One research session checks the sandbox before a round runs.', fix: `On Claude Code ${gate.claude}: a few minutes, on your Claude plan. A round asked meanwhile waits for it.`, passing: true };
  }
  return null;
}
