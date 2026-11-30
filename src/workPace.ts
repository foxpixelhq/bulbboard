// Work pace: how hard Bulbboard works this Mac. One typed table of levels over five settings (the knobs);
// the level is read off the knobs' values, never stored, and choosing one writes all five in one update
// (SettingsStore.applyPace). A file whose knobs match no row is Custom, and nothing in it changes.
import { totalmem, cpus } from 'node:os';
import { MEMORY_PER_SESSION } from './capacity.ts';
import { MAX_SLOTS } from './heavyRun.ts';

/** The settings a level sets. Test repeats, review make-up and model/effort are not among them. */
export const PACE_KEYS = ['maxBackground', 'busyLoadPercent', 'minFreeMemoryPercent', 'heavyRunSlots', 'workerSubagents'] as const;
export type PaceKey = (typeof PACE_KEYS)[number];
export type PaceValues = Record<PaceKey, number>;

export type PaceId = 'light' | 'balanced' | 'full';
/** What the setting reads as: a level of the table, or Custom for knobs that match none. */
export type PaceLevelId = PaceId | 'custom';

/** The Mac a level is sized to: its cores and its memory. */
export interface MacSize {
  cores: number;
  memoryBytes: number;
}

export interface PaceLevel {
  id: PaceId;
  label: string;
  /** What it does to the Mac, in plain words (shown on the page). */
  says: string;
  values: PaceValues;
}

/** What a level is for the page: the table, which level the knobs read as, and the Mac the numbers were sized to. */
export interface PaceView {
  level: PaceLevelId;
  levels: PaceLevel[];
  mac: { cores: number; memoryGiB: number };
}

export const macSize = (): MacSize => ({ cores: Math.max(1, cpus().length), memoryBytes: totalmem() });

/**
 * A heavy command (a test suite with a browser) counted as this much memory when Full speed sizes the slots
 * to the Mac, as MEMORY_PER_SESSION counts a session.
 */
export const MEMORY_PER_HEAVY_RUN = 3 * 2 ** 30;
/** Full speed counts on at most this share of the Mac's memory for sessions and heavy commands: macOS needs the rest. */
const MEMORY_SHARE = 0.95;
/** The ceiling of Trunks: the setting's max (src/settings.ts) and Full speed's top. Heavy-run slots' ceiling is MAX_SLOTS (src/heavyRun.ts). */
export const MAX_TRUNKS = 32;

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/**
 * The levels for a Mac. Light and Balanced are fixed numbers: Balanced is the app's defaults, so a user who
 * never touched the knobs reads as Balanced on any Mac. Full speed is sized to the Mac, as src/capacity.ts
 * sizes admission by its cores: one session per core and one heavy command per two cores, as far as memory
 * holds them, up to the knobs' ceilings and never below Balanced's own numbers.
 */
export function paceLevels(mac: MacSize): PaceLevel[] {
  const usable = mac.memoryBytes * MEMORY_SHARE;
  const trunks = clamp(Math.min(mac.cores, Math.floor(usable / MEMORY_PER_SESSION)), 6, MAX_TRUNKS);
  const slots = clamp(Math.min(Math.floor(mac.cores / 2), Math.floor(usable / MEMORY_PER_HEAVY_RUN)), 2, MAX_SLOTS);
  return [
    {
      id: 'light',
      label: 'Light',
      says: 'Leaves the Mac to you: few sessions, one heavy command at a time.',
      values: { maxBackground: 3, busyLoadPercent: 60, minFreeMemoryPercent: 35, heavyRunSlots: 1, workerSubagents: 1 },
    },
    {
      id: 'balanced',
      label: 'Balanced',
      says: 'The defaults: a fair share of the Mac, with room left for your own work.',
      values: { maxBackground: 6, busyLoadPercent: 85, minFreeMemoryPercent: 20, heavyRunSlots: 2, workerSubagents: 0 },
    },
    {
      id: 'full',
      label: 'Full speed',
      says: 'Gives the whole Mac to AI work; other apps will slow down.',
      values: { maxBackground: trunks, busyLoadPercent: 100, minFreeMemoryPercent: 5, heavyRunSlots: slots, workerSubagents: 0 },
    },
  ];
}

/** The level whose row the values match in every knob (the first one), else Custom. */
export function paceOf(values: PaceValues, levels: readonly PaceLevel[]): PaceLevelId {
  return levels.find((level) => PACE_KEYS.every((key) => level.values[key] === values[key]))?.id ?? 'custom';
}

export function paceView(values: PaceValues, mac: MacSize): PaceView {
  const levels = paceLevels(mac);
  return { level: paceOf(values, levels), levels, mac: { cores: mac.cores, memoryGiB: Math.round(mac.memoryBytes / 2 ** 30) } };
}

/**
 * What the page says after a level was picked: the level, or for Custom what the values read as now. The
 * level is read from the values, so Custom cannot be chosen: picking it changes nothing, and it says so.
 */
export function paceMessage(picked: string, view: PaceView): string {
  const label = view.levels.find((l) => l.id === view.level)?.label;
  if (picked !== 'custom') return `Work pace: ${label ?? 'Custom'}.`;
  return label === undefined
    ? 'Custom: the values below are your own. Change them there.'
    : `The values below are ${label}, so that is what it reads as. Change one of them and it reads as Custom.`;
}
