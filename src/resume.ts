import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { writeAtomically } from './store.ts';

const MAX_RESUME_MS = 7 * 24 * 3600_000;

/**
 * "Resume anyway" lasts until the plan window that caused the pause resets. It is kept on disk so a
 * restart of the server does not quietly pause the work again.
 */
export async function loadResume(file: string, now = Date.now()): Promise<number | null> {
  try {
    const saved: unknown = JSON.parse(await readFile(file, 'utf8'));
    const until = isRecord(saved) ? saved.resumedUntil : null;
    // A plan window is at most 7 days; a later time would switch the pause off for every future window.
    return typeof until === 'number' && until > now && until <= now + MAX_RESUME_MS ? until : null;
  } catch {
    return null; // Nothing saved yet, or the file is damaged: no resume.
  }
}

export async function saveResume(file: string, resumedUntil: number | null): Promise<void> {
  await writeAtomically(file, `${JSON.stringify({ resumedUntil }, null, 2)}\n`);
}
