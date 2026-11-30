import { readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';
import { writeAtomically } from './store.ts';

/**
 * A session's note that it is waiting on someone else: a review, a deploy, another team. Such a
 * session polls and looks "working" forever; with a note the page shows it apart and
 * `bulbboard wait` counts it as settled. One file per session, like the usage readings.
 */
export interface WaitNote {
  sessionId: string;
  what: string;
  since: number;
  /** When the note lapses on its own. */
  until: number;
}

const SESSION_ID = /^[\w-]{1,80}$/;
export const MAX_WAIT_TEXT = 200;
export const DEFAULT_WAIT_MS = 24 * 3_600_000;
export const MAX_WAIT_MS = 7 * 24 * 3_600_000;

/** Notes still in force, by session id. Lapsed and unreadable notes are deleted. */
export async function readWaits(dir: string, now = Date.now()): Promise<Map<string, WaitNote>> {
  const notes = new Map<string, WaitNote>();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return notes;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(dir, name);
    const note = parseNote(await readFile(file, 'utf8').catch(() => ''));
    if (!note || note.until <= now || `${note.sessionId}.json` !== name) {
      await rm(file, { force: true });
      continue;
    }
    notes.set(note.sessionId, note);
  }
  return notes;
}

function parseNote(text: string): WaitNote | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(raw)) return null;
  const { sessionId, what, since, until } = raw;
  if (typeof sessionId !== 'string' || !SESSION_ID.test(sessionId)) return null;
  if (typeof what !== 'string' || what === '' || what.length > MAX_WAIT_TEXT) return null;
  if (typeof since !== 'number' || typeof until !== 'number') return null;
  return { sessionId, what, since, until };
}

/** Why a note cannot be saved, or null. */
export function waitProblem(what: unknown, minutes: unknown): string | null {
  if (typeof what !== 'string' || what.trim() === '') return 'Say what the session waits on, for example "review of PR #42".';
  if (what.length > MAX_WAIT_TEXT) return `Keep it under ${MAX_WAIT_TEXT} characters.`;
  if (minutes !== undefined && minutes !== null) {
    if (typeof minutes !== 'number' || !Number.isInteger(minutes) || minutes < 1 || minutes * 60_000 > MAX_WAIT_MS) {
      return 'The wait lasts from 1 minute to 7 days.';
    }
  }
  return null;
}

export async function writeWait(dir: string, note: WaitNote): Promise<void> {
  if (!SESSION_ID.test(note.sessionId)) throw new Error('Not a session id.');
  await writeAtomically(path.join(dir, `${note.sessionId}.json`), `${JSON.stringify(note, null, 2)}\n`);
}

export async function clearWait(dir: string, sessionId: string): Promise<boolean> {
  if (!SESSION_ID.test(sessionId)) return false;
  const file = path.join(dir, `${sessionId}.json`);
  try {
    await rm(file);
    return true;
  } catch {
    return false;
  }
}
