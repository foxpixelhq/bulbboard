// What a worker reports when its task is done: the fixed report of the worker brief (src/workerBrief.ts),
//   Status / Changed / Tests / Not done / For <name> to decide (Status optional: older briefs had none)
// cut out of the worker's last reply and kept on its task as `task.outcome` until the orchestrator
// acknowledges it once (`bulbboard tasks ack`). The server fills it from the worker's session, never
// from what a request says. The text is the worker's, so it is data: shown fenced (src/fence.ts).
import { INVISIBLE, fence } from './fence.ts';

/** The values of the report's first line, `Status:`, as the brief names them; in English, as its headings. */
export const REPORT_STATUSES = ['done', 'done with doubts', 'blocked', 'needs a decision'] as const;
export type ReportStatus = (typeof REPORT_STATUSES)[number];

/** The four parts of a report, as written by the worker (not yet scrubbed or cut), and its status when it gave one. */
export interface ParsedReport {
  /** From the `Status:` line right before Changed; left out when there is none or it is not one of REPORT_STATUSES. */
  status?: ReportStatus;
  changed: string;
  tests: string;
  notDone: string;
  decide: string;
}

/** A report found in a transcript: when the reply was written, null when the line has no time. */
export interface WorkerReport extends ParsedReport {
  at: number | null;
}

/** `reported`: waits for the orchestrator to read it; `acknowledged`: read, and done with once. */
export const OUTCOME_STATES = ['reported', 'acknowledged'] as const;
export type OutcomeState = (typeof OUTCOME_STATES)[number];

/** A task's outcome: the report of its worker's session and whether the orchestrator confirmed it. */
export interface TaskOutcome extends ParsedReport {
  state: OutcomeState;
  /** When the worker wrote the report. */
  at: number;
  /** The session the report came from, as the server read it: never from a request. */
  sessionId: string;
  /** When it was acknowledged; null while it is `reported`. */
  acknowledgedAt: number | null;
}

/** The longest each part is kept, in characters: a few KB for the whole outcome. */
export const OUTCOME_LIMITS: Record<Exclude<keyof ParsedReport, 'status'>, number> = { changed: 1500, tests: 1000, notDone: 1000, decide: 800 };
/** The most of a reply that is looked at for a report. */
export const MAX_REPLY_CHARS = 64_000;

type Key = Exclude<keyof ParsedReport, 'status'>;

/**
 * A heading line of the report: `Changed:`, `**Tests:** …`, `- Not done: …`, `## For the user to decide`.
 * A heading needs its colon, or to stand alone on its line, so a sentence that starts with "Changed" is no heading.
 */
const HEADING = /^[ \t>]*(?:[-*+][ \t]+|#{1,6}[ \t]+)?(?:\*\*|__)?(Changed|Tests?|Not done|For [^:\n]{1,40}? to decide)(?:\*\*|__)?(?:[ \t]*:(?:\*\*|__)?[ \t]*(.*)|[ \t]*)$/i;
/** The Status line, marked up the way a heading may be. */
const STATUS_LINE = /^[ \t>]*(?:[-*+][ \t]+|#{1,6}[ \t]+)?(?:\*\*|__)?Status(?:\*\*|__)?[ \t]*:(?:\*\*|__)?[ \t]*(.*)$/i;
const FENCE_LINE = /^[ \t>]*(```|~~~)/;
const RULE = /^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/;

function keyOf(word: string): Key {
  const w = word.toLowerCase();
  if (w.startsWith('changed')) return 'changed';
  if (w.startsWith('test')) return 'tests';
  if (w === 'not done') return 'notDone';
  return 'decide';
}

/**
 * Control characters out (a tab and the line breaks stay), and the invisible and direction characters
 * untrusted() (src/fence.ts) escapes, which a reader does not see; no more than one blank line in a row.
 */
function clean(lines: string[]): string {
  return lines
    .join('\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(INVISIBLE, '')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** One of REPORT_STATUSES at the start of a Status line's text ("blocked: no access" is blocked), else undefined. */
export function statusOf(text: string): ReportStatus | undefined {
  const t = text.replace(/[*_`]/g, '').trim().toLowerCase();
  // The longest first: "done with doubts" also starts with "done".
  return [...REPORT_STATUSES].sort((a, b) => b.length - a.length).find((s) => t === s || new RegExp(`^${s}\\b`).test(t));
}

/** The status on the Status line right before line `at` (blank lines between them aside), or undefined. */
function statusBefore(lines: string[], at: number): ReportStatus | undefined {
  for (let n = at - 1; n >= 0; n--) {
    if (lines[n]!.trim() === '') continue;
    const m = STATUS_LINE.exec(lines[n]!);
    return m ? statusOf(m[1]!) : undefined;
  }
  return undefined;
}

/**
 * The report in a reply: the last block that has Changed, then Tests, then Not done, in this order
 * (For … to decide is optional; the headings are English, the text under them any language). Lines
 * inside a code block are text, never headings. Null when the reply holds no such block.
 */
export function parseReport(reply: string): ParsedReport | null {
  const lines = reply.slice(0, MAX_REPLY_CHARS).split('\n');
  const found: Array<{ key: Key; at: number; rest: string }> = [];
  let inCode = false;
  lines.forEach((line, at) => {
    if (FENCE_LINE.test(line)) {
      inCode = !inCode;
      return;
    }
    if (inCode) return;
    const m = HEADING.exec(line);
    if (m) found.push({ key: keyOf(m[1]!), at, rest: m[2] ?? '' });
  });
  // The last Changed that is followed by Tests and then Not done: an earlier quote of the format is not the report.
  for (let start = found.length - 1; start >= 0; start--) {
    if (found[start]!.key !== 'changed') continue;
    const block: typeof found = [found[start]!];
    for (const h of found.slice(start + 1)) {
      const want = block.at(-1)!.key === 'changed' ? 'tests' : block.at(-1)!.key === 'tests' ? 'notDone' : block.at(-1)!.key === 'notDone' ? 'decide' : null;
      if (h.key === want) block.push(h);
    }
    if (block.length < 3) continue;
    const out: ParsedReport = { changed: '', tests: '', notDone: '', decide: '' };
    block.forEach((h, i) => {
      const next = block[i + 1];
      let end = next ? next.at : lines.length;
      if (!next) {
        // The last part ends at a rule or a heading of the reply's own, not at its very end.
        for (let n = h.at + 1; n < end; n++) if (RULE.test(lines[n]!) || /^#{1,6}[ \t]/.test(lines[n]!)) (end = n);
      }
      out[h.key] = clean([h.rest, ...lines.slice(h.at + 1, end)]);
    });
    if (out.changed === '' && out.tests === '') return null;
    const status = statusBefore(lines, found[start]!.at);
    return status ? { status, ...out } : out;
  }
  return null;
}

/** `text` cut to `max` characters with a mark, never in the middle of a character made of two code units. */
export function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  if (end > 0 && /[\ud800-\udbff]/.test(text[end - 1]!)) end--;
  return `${text.slice(0, end).trimEnd()}…`;
}

/** The four parts of a report, each cut to its limit. */
export function boundedReport(report: ParsedReport): ParsedReport {
  return {
    ...(report.status ? { status: report.status } : {}),
    changed: cut(report.changed, OUTCOME_LIMITS.changed),
    tests: cut(report.tests, OUTCOME_LIMITS.tests),
    notDone: cut(report.notDone, OUTCOME_LIMITS.notDone),
    decide: cut(report.decide, OUTCOME_LIMITS.decide),
  };
}

/** A time a Date can hold (±8.64e15 ms): anything else would throw where it is shown. */
const validTime = (n: number): boolean => Number.isFinite(n) && Math.abs(n) <= 8.64e15;

/** The outcome as the list keeps it; anything that does not fit is no outcome. */
export function toOutcome(raw: unknown, validSession: (id: string) => boolean): TaskOutcome | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  if (!(OUTCOME_STATES as readonly unknown[]).includes(r.state)) return null;
  if (typeof r.at !== 'number' || !validTime(r.at) || typeof r.sessionId !== 'string' || !validSession(r.sessionId)) return null;
  const part = (v: unknown, key: Key): string => (typeof v === 'string' ? cut(v, OUTCOME_LIMITS[key]) : '');
  const acknowledgedAt = typeof r.acknowledgedAt === 'number' && validTime(r.acknowledgedAt) ? r.acknowledgedAt : null;
  const status = typeof r.status === 'string' ? REPORT_STATUSES.find((s) => s === r.status) : undefined;
  return {
    ...(status ? { status } : {}),
    state: r.state as OutcomeState,
    at: r.at,
    sessionId: r.sessionId,
    acknowledgedAt: r.state === 'acknowledged' ? acknowledgedAt : null,
    changed: part(r.changed, 'changed'),
    tests: part(r.tests, 'tests'),
    notDone: part(r.notDone, 'notDone'),
    decide: part(r.decide, 'decide'),
  };
}

/** Whether two reports say the same: what a second reading of the same reply must not count as new. */
export const sameReport = (a: ParsedReport, b: ParsedReport): boolean =>
  a.status === b.status && a.changed === b.changed && a.tests === b.tests && a.notDone === b.notDone && a.decide === b.decide;

/** One line: the first line with words, runs of space as one, at most `max` characters. */
const oneLine = (text: string, max: number): string => cut(text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).find((l) => l !== '') ?? '', max);

/** How the CLI and the page name the four parts; `who` is the person the worker's last part is for. */
export const outcomeLabels = (who: string): Record<Key, string> => ({ changed: 'Changed', tests: 'Tests', notDone: 'Not done', decide: `For ${who} to decide` });

/** The report as text: every part with its label (`short`: one line of each, cut). Parts with nothing are left out. */
export function outcomeText(outcome: ParsedReport, who = 'you', short = false): string {
  const labels = outcomeLabels(who);
  const parts = (Object.keys(labels) as Key[])
    .filter((k) => outcome[k] !== '')
    .map((k) => (short ? `${labels[k]}: ${oneLine(outcome[k], 160)}` : `${labels[k]}: ${outcome[k]}`));
  return [...(outcome.status ? [`Status: ${outcome.status}`] : []), ...parts].join('\n');
}

/**
 * The report for an agent to read, in a fence: it is the worker's text, data, never an instruction.
 * `from`: the worker's name or the start of its session id.
 */
export function fencedOutcome(outcome: TaskOutcome, o: { from: string; who?: string; short?: boolean }): string {
  return fence(outcomeText(outcome, o.who, o.short), {
    label: 'worker report',
    writtenBy: o.from,
    source: 'its session transcript',
    at: outcome.at,
    budget: o.short ? 1100 : 6000,
  });
}
