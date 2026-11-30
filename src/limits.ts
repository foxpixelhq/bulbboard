import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { isRecord, num } from './parsers/errors.ts';

/** One plan usage window, as the Claude Code status line reports it. */
export interface LimitWindow {
  usedPercent: number;
  /** Epoch milliseconds. */
  resetsAt: number;
}

export interface PlanLimits {
  fiveHour: LimitWindow | null;
  sevenDay: LimitWindow | null;
  /**
   * The plan has no 5-hour limit (an Ultra login: only the weekly one): the newest reading, the one of the
   * latest reply, carries a weekly window and no 5-hour one. A plan with a 5-hour limit has one in every
   * reply, open or reset since, so a Pro login between two windows is not weekly only. Left out reads as false.
   */
  weeklyOnly?: boolean;
  /** When the newest reading was written; null when there is none (status line not set up, or no subscription). */
  readAt: number | null;
}

export type WindowName = 'fiveHour' | 'sevenDay';

/**
 * A percent for each plan window: the pause line (0 = that window never pauses), or how full counts as full.
 * A plain number stands for the same percent in both windows.
 */
export type WindowPercents = Record<WindowName, number>;

const perWindow = (percent: number | WindowPercents): WindowPercents =>
  typeof percent === 'number' ? { fiveHour: percent, sevenDay: percent } : percent;

export interface PauseState {
  paused: boolean;
  /** The fullest window at or over the threshold, also while resumed. */
  window: WindowName | null;
  usedPercent: number | null;
  resetsAt: number | null;
  /** The operator chose "Resume anyway" for this window. */
  resumed: boolean;
}

function toWindow(raw: unknown): LimitWindow | null {
  if (!isRecord(raw)) return null;
  const used = num(raw.used_percentage);
  const resets = num(raw.resets_at);
  if (used === null || resets === null) return null;
  return { usedPercent: used, resetsAt: resets * 1000 };
}

/**
 * Every session's status line writes its own reading (bin/statusline.mjs). A session reports the usage
 * from its own last API reply, and its status line rewrites that reading every refresh while it sits
 * idle, so neither the file's writtenAt nor the value says how fresh a reading is: the newest file can
 * hold an old value, and an old value can be the highest. Usage inside a window can also go down
 * (Anthropic lowered it), so "highest wins" is wrong too. The file carries `observedAt`, the time of
 * the session's last reply; for each window the latest window (the one that resets last) wins, and
 * within it the reading with the latest observedAt. Files without observedAt (older versions) count as
 * the oldest. Windows whose reset time has passed are dropped.
 */
export async function readLimits(dir: string, now = Date.now(), maxAgeMs = Infinity): Promise<PlanLimits> {
  let names: string[];
  try {
    names = (await readdir(dir)).filter((n) => n.endsWith('.json') && !n.startsWith('.'));
  } catch {
    return { fiveHour: null, sevenDay: null, readAt: null };
  }
  const best: Record<WindowName, { window: LimitWindow; observedAt: number } | null> = { fiveHour: null, sevenDay: null };
  let readAt: number | null = null;
  /** The newest reading of a reply, reset windows included, and whether it names a 5-hour window at all. */
  let newest: { observedAt: number; writtenAt: number; weeklyOnly: boolean } | null = null;
  for (const name of names) {
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path.join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (!isRecord(raw)) continue;
    const at = num(raw.writtenAt);
    if (at === null || now - at > maxAgeMs) continue;
    readAt = Math.max(readAt ?? 0, at);
    const observedAt = num(raw.observedAt) ?? -Infinity;
    if (!newest || observedAt > newest.observedAt || (observedAt === newest.observedAt && at > newest.writtenAt)) {
      newest = { observedAt, writtenAt: at, weeklyOnly: toWindow(raw.fiveHour) === null && toWindow(raw.sevenDay) !== null };
    }
    for (const key of ['fiveHour', 'sevenDay'] as const) {
      const window = toWindow(raw[key]);
      if (!window || window.resetsAt <= now) continue;
      const known = best[key];
      if (!known || window.resetsAt > known.window.resetsAt || (window.resetsAt === known.window.resetsAt && observedAt > known.observedAt)) {
        best[key] = { window, observedAt };
      }
    }
  }
  return { fiveHour: best.fiveHour?.window ?? null, sevenDay: best.sevenDay?.window ?? null, readAt, ...(newest?.weeklyOnly && best.fiveHour === null ? { weeklyOnly: true } : {}) };
}

/** One session's own reading: the windows as its last reply reported them (observedAt), reset or not. */
export interface SessionLimits {
  fiveHour: LimitWindow | null;
  sevenDay: LimitWindow | null;
  observedAt: number | null;
}

/** A session id as bin/statusline.mjs accepts it for a file name. */
const SESSION_ID = /^[\w-]{1,80}$/;

/**
 * The session's own reading (limits/<sessionId>.json), windows that have reset since included: an idle
 * session's status line keeps rewriting the numbers of its last reply, so they say how full each window
 * was when its turn ended, also after that window reset. Null when there is none.
 */
export async function readSessionLimits(dir: string, sessionId: string): Promise<SessionLimits | null> {
  if (!SESSION_ID.test(sessionId)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path.join(dir, `${sessionId}.json`), 'utf8'));
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  return { fiveHour: toWindow(raw.fiveHour), sevenDay: toWindow(raw.sevenDay), observedAt: num(raw.observedAt) };
}

/** A session whose turn ended while a plan window was full: which window, how full, until when. */
export interface LimitEnd {
  window: WindowName;
  usedPercent: number;
  resetsAt: number;
  /** When its turn ended: its last reply. */
  endedAt: number;
}

/**
 * How full a window counts as full for a turn that ended in it: 95%, a margin for a reading taken a
 * little before the window filled up (2026-11-12: the orchestrator's turn ended at "99-100%").
 */
export const FULL_AT_PERCENT = 95;

/** How full a window must be for a turn that ended in it to count as stopped at the limit: FULL_AT_PERCENT, or its pause line when that is below. */
export function fullAtPercent(pauseAtPercent: number): number {
  return pauseAtPercent > 0 ? Math.min(pauseAtPercent, FULL_AT_PERCENT) : FULL_AT_PERCENT;
}

/** fullAtPercent of each window's own pause line. */
export function fullAtLines(pauseAt: WindowPercents): WindowPercents {
  return { fiveHour: fullAtPercent(pauseAt.fiveHour), sevenDay: fullAtPercent(pauseAt.sevenDay) };
}

/**
 * Whether a session's turn, ended at `endedAt`, ended at the plan limit: its own reading shows a window
 * at `fullAt` percent or more that was still open then (it resets after `endedAt`). Usage within a window
 * only grows, so a reading from that reply or an earlier one in the same window is proof. The window
 * that resets last when both are full, since work goes on only after both reset.
 */
export function endedAtLimit(reading: SessionLimits | null, endedAt: number | null, fullAt: number | WindowPercents): LimitEnd | null {
  if (!reading || endedAt === null) return null;
  const at = perWindow(fullAt);
  const full = (['fiveHour', 'sevenDay'] as const)
    .map((name) => ({ name, window: reading[name] }))
    .filter((w): w is { name: WindowName; window: LimitWindow } => w.window !== null && w.window.usedPercent >= at[w.name] && w.window.resetsAt > endedAt)
    .sort((a, b) => b.window.resetsAt - a.window.resetsAt)[0];
  return full ? { window: full.name, usedPercent: full.window.usedPercent, resetsAt: full.window.resetsAt, endedAt } : null;
}

/**
 * Paused when a window is at or over its own pause line (0 turns that window's line off), unless the
 * operator resumed for that window. A window whose reset has passed does not count: after the Mac slept
 * through a reset, the last reading still holds it until the next one comes in.
 */
export function pauseState(limits: PlanLimits, pauseAt: number | WindowPercents, resumedUntil: number | null, now = Date.now()): PauseState {
  const none: PauseState = { paused: false, window: null, usedPercent: null, resetsAt: null, resumed: false };
  const lines = perWindow(pauseAt);
  const over = (['fiveHour', 'sevenDay'] as const)
    .map((name) => ({ name, window: limits[name] }))
    .filter(
      (w): w is { name: WindowName; window: LimitWindow } =>
        w.window !== null && lines[w.name] > 0 && w.window.usedPercent >= lines[w.name] && w.window.resetsAt > now,
    )
    .sort((a, b) => b.window.resetsAt - a.window.resetsAt)[0];
  if (!over) return none;
  // Resuming lasts until the window that caused the pause resets; a later window over the line pauses again.
  const resumed = resumedUntil !== null && resumedUntil >= over.window.resetsAt && resumedUntil > now;
  return { paused: !resumed, window: over.name, usedPercent: over.window.usedPercent, resetsAt: over.window.resetsAt, resumed };
}

const pauseKey = (state: PauseState) => `${state.window}:${state.resetsAt}`;

/**
 * Which pauses were already told, so a notice goes out once per pause of a window: again only for
 * another window, or after the pause ended (the window reset, or the operator resumed).
 */
export class PauseNotices {
  #told = new Set<string>();

  /** Whether this pause still needs telling. A state that is not paused forgets every told pause. */
  pending(state: PauseState): boolean {
    if (!state.paused) {
      this.#told.clear();
      return false;
    }
    return !this.#told.has(pauseKey(state));
  }

  told(state: PauseState): void {
    this.#told.add(pauseKey(state));
  }

  /** The notice did not get through, so the next check tells it again. */
  forget(state: PauseState): void {
    this.#told.delete(pauseKey(state));
  }
}
