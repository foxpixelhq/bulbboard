import { readFile } from 'node:fs/promises';
import { isRecord } from './parsers/errors.ts';
import { writeAtomically } from './store.ts';

/**
 * The setup guide on the page. It opens by itself only on a first start (no guide file when the server
 * started, whatever setup wrote besides); after that it is reopened from Settings or the Setup chip.
 */
export type GuideStatus = 'finished' | 'skipped' | null;

/**
 * The guided tour that follows the setup guide on a first start, kept in the same file: `due` from the
 * moment the setup guide ends on a first start until the tour is closed (finished, skipped or Esc),
 * then `seen`. Null for a setup that ended before the tour existed, or from Settings: the tour then
 * starts only when asked for.
 */
export type TourState = 'due' | 'seen' | null;

export interface GuideFile {
  status: GuideStatus;
  tour: TourState;
}

export async function readGuide(file: string): Promise<GuideFile> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!isRecord(raw)) return { status: null, tour: null };
    return {
      status: raw.status === 'finished' || raw.status === 'skipped' ? raw.status : null,
      tour: raw.tour === 'due' || raw.tour === 'seen' ? raw.tour : null,
    };
  } catch {
    return { status: null, tour: null };
  }
}

export async function readGuideStatus(file: string): Promise<GuideStatus> {
  return (await readGuide(file)).status;
}

/** Writes the whole file: what is not given stays as it was (the tour's state, when only the status changes). */
export async function writeGuide(file: string, change: Partial<GuideFile>): Promise<GuideFile> {
  const before = await readGuide(file);
  const next: GuideFile = { status: change.status ?? before.status, tour: change.tour ?? before.tour };
  const record = { ...(next.status ? { status: next.status } : {}), ...(next.tour ? { tour: next.tour } : {}), at: new Date().toISOString() };
  await writeAtomically(file, `${JSON.stringify(record, null, 2)}\n`);
  return next;
}

export async function writeGuideStatus(file: string, status: Exclude<GuideStatus, null>): Promise<GuideFile> {
  return writeGuide(file, { status });
}
