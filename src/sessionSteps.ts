// A session's own steps: the task list Claude Code keeps while a session works, one file per step in
// ~/.claude/tasks/<session id>/<n>.json ({ id, subject, description, activeForm, status, blocks,
// blockedBy }), next to its .lock and .highwatermark. Bulbboard reads them for the line under a task
// card ("3/7 · Writing the tests") and never writes there. Their text is the session's, so the page
// shows it as text, never as markup.
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';

export interface SessionSteps {
  /** Steps completed. */
  done: number;
  /** Steps in the list, done or not. */
  total: number;
  /** The step in progress, as Claude Code words it while it runs ("Writing the tests"); null when none is. */
  current: string | null;
}

export const STEP_STATUSES = ['pending', 'in_progress', 'completed'] as const;
/** More steps than this is not a list a line can sum up; the rest are not read. */
export const MAX_STEPS = 200;
/** A step file larger than this is not one Claude Code wrote; it is skipped. */
export const MAX_STEP_BYTES = 64 * 1024;
const MAX_TEXT = 120;
const STEP_FILE = /^(\d{1,6})\.json$/;
/** A session id as a folder name: nothing that leaves the tasks folder. */
const FOLDER = /^[\w-]{1,80}$/;

/** One line of plain text, at most MAX_TEXT characters: control characters and runs of space become one space. */
function oneLine(value: string): string {
  const line = value.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();
  return line.length > MAX_TEXT ? `${line.slice(0, MAX_TEXT - 1).trimEnd()}…` : line;
}

/** One step file's text, or null when it is not a step: what counts and what the line says. */
export function parseStep(text: string): { id: number; status: (typeof STEP_STATUSES)[number]; words: string } | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw) || !(STEP_STATUSES as readonly unknown[]).includes(raw.status) || typeof raw.subject !== 'string') return null;
  const id = Number(raw.id);
  const active = typeof raw.activeForm === 'string' ? oneLine(raw.activeForm) : '';
  const words = active || oneLine(raw.subject);
  if (words === '') return null;
  return { id: Number.isFinite(id) ? id : Number.MAX_SAFE_INTEGER, status: raw.status as (typeof STEP_STATUSES)[number], words };
}

/**
 * The steps of session `sessionId` under `dir` (~/.claude/tasks), or null when it keeps no list (no
 * folder, only its lock, or no step that can be read). Unreadable or odd files are skipped, never fixed.
 */
export async function readSteps(dir: string, sessionId: string): Promise<SessionSteps | null> {
  if (!FOLDER.test(sessionId)) return null;
  const folder = path.join(dir, sessionId);
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return null;
  }
  const files = names
    .map((name) => ({ name, n: Number(STEP_FILE.exec(name)?.[1] ?? NaN) }))
    .filter((f) => Number.isFinite(f.n))
    .sort((a, b) => a.n - b.n)
    .slice(0, MAX_STEPS);
  const steps = [];
  for (const { name } of files) {
    const file = path.join(folder, name);
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_STEP_BYTES) continue;
      const step = parseStep(await readFile(file, 'utf8'));
      if (step) steps.push(step);
    } catch {
      // Gone between the listing and the read (a step deleted), or not readable: skipped.
    }
  }
  if (steps.length === 0) return null;
  const current = steps.filter((s) => s.status === 'in_progress').sort((a, b) => a.id - b.id)[0];
  return { done: steps.filter((s) => s.status === 'completed').length, total: steps.length, current: current?.words ?? null };
}
