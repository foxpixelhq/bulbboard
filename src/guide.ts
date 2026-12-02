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

/**
 * The guide's answer for findings another tool left in ~/.claude/findings (src/install.ts foreignFindings):
 * 'adopt' reads them in the Inbox, 'own' keeps a folder of Bulbboard's own. 'pending' from the start that found
 * them until the person answers, so the question outlives a restart (Bulbboard reads its own folder meanwhile).
 * Null when nothing was asked.
 */
export type FindingsChoice = 'adopt' | 'own' | 'pending' | null;

/** The guide holds an answer to adopt or own. */
export const findingsAnswered = (guide: Pick<GuideFile, 'findings'>): boolean => guide.findings === 'adopt' || guide.findings === 'own';

export interface GuideFile {
  status: GuideStatus;
  tour: TourState;
  findings: FindingsChoice;
}

export async function readGuide(file: string): Promise<GuideFile> {
  try {
    const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
    if (!isRecord(raw)) return { status: null, tour: null, findings: null };
    return {
      status: raw.status === 'finished' || raw.status === 'skipped' ? raw.status : null,
      tour: raw.tour === 'due' || raw.tour === 'seen' ? raw.tour : null,
      findings: raw.findings === 'adopt' || raw.findings === 'own' || raw.findings === 'pending' ? raw.findings : null,
    };
  } catch {
    return { status: null, tour: null, findings: null };
  }
}

export async function readGuideStatus(file: string): Promise<GuideStatus> {
  return (await readGuide(file)).status;
}

/**
 * A first start: the page has never been through the setup guide. A guide.json that holds only the findings
 * answer (given in the guide before it ended) is still one.
 */
export const isFirstStart = (guide: GuideFile): boolean => guide.status === null && guide.tour === null;

/** Writes the whole file: what is not given stays as it was (the tour's state, when only the status changes). */
export async function writeGuide(file: string, change: Partial<GuideFile>): Promise<GuideFile> {
  const before = await readGuide(file);
  const next: GuideFile = { status: change.status ?? before.status, tour: change.tour ?? before.tour, findings: change.findings ?? before.findings };
  const record = {
    ...(next.status ? { status: next.status } : {}),
    ...(next.tour ? { tour: next.tour } : {}),
    ...(next.findings ? { findings: next.findings } : {}),
    at: new Date().toISOString(),
  };
  await writeAtomically(file, `${JSON.stringify(record, null, 2)}\n`);
  return next;
}

export async function writeGuideStatus(file: string, status: Exclude<GuideStatus, null>): Promise<GuideFile> {
  return writeGuide(file, { status });
}
