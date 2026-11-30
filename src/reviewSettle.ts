// A finished review gives its session slot back: once its report.md and result.json are written, its
// background session is stopped (the conversation is kept, a wake continues it). A review that failed or
// wrote no result is left as it is, so what happened stays visible.
import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { Session } from './parsers/agents.ts';
import { type ReviewFile, type ReviewRecord, reviewView } from './review.ts';

export interface SettleDeps {
  reviewsDir: string;
  /** The reviews folder under each of its names (reviewRoots). */
  roots: string[];
  /** Every review folder, read now. */
  read: () => Promise<ReviewFile[]>;
  sessions: () => Array<Session & { activity?: string }> | null;
  /** `claude stop`: ok when the session was stopped. */
  stop: (id: string) => Promise<{ ok: boolean }>;
  write: (record: ReviewRecord) => Promise<void>;
  now?: () => number;
}

const exists = (file: string) =>
  stat(file).then(
    (s) => s.isFile(),
    () => false,
  );

/**
 * Stops the session of every review that has its final report. The result.json comes last in a brief,
 * after the report of the coordinator (and, for a council, after the challenge round), so a review
 * without a readable result.json, or without report.md, is never stopped. A session still working (it
 * writes its closing reply after the result) is left until it is idle. Each review is settled once:
 * `settledAt` in its record is set, so a later wake of the conversation is not stopped again.
 * Returns the ids of the reviews whose session was stopped now.
 */
export async function settleReviews(deps: SettleDeps): Promise<string[]> {
  const list = deps.sessions();
  if (list === null) return [];
  const now = deps.now ?? Date.now;
  const stopped: string[] = [];
  for (const file of await deps.read()) {
    const { record } = file;
    if (record.settledAt || !file.result || record.status === 'failed') continue;
    if (!(await exists(path.join(deps.reviewsDir, record.id, 'report.md')))) continue;
    const view = reviewView(file, list, deps.reviewsDir, now(), deps.roots);
    const live = view.session?.live ? list.find((s) => s.id === view.session!.id && s.kind === 'background' && s.live) : undefined;
    if (live) {
      if (live.activity !== 'idle') continue;
      const result = await deps.stop(live.id!);
      if (!result.ok) continue;
      stopped.push(record.id);
    }
    await deps.write({ ...record, settledAt: now() });
  }
  return stopped;
}
