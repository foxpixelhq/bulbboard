// The spec of a task: what the orchestrator's spec skill writes after one round of questions, before the
// analysis and the plan (src/specStep.ts). Four short parts, Problem, Discovery, Solution and Requirements,
// kept on the task so the page shows them when its tile opens. The limits are here, in code, not only in the
// skill: a spec longer than this is refused with the reason.
//
// Accepting a spec is the person's alone: Accept on the page (a pageOnly action), or their yes typed into the
// orchestrator, which Bulbboard finds in the transcript itself (src/quoteCheck.ts, findReply). The acceptance
// is bound to a hash of the four parts: a spec changed after it was accepted is no longer accepted.
import { createHash } from 'node:crypto';
import { fence } from './fence.ts';
import { isRecord } from './parsers/errors.ts';
import { sentencesOf } from './quoteCheck.ts';
import { type ScrubSink, scrubFor } from './scrub.ts';

/** The four parts, in the order the spec shows them. Their names stay English in every language. */
export const SPEC_PARTS = ['Problem', 'Discovery', 'Solution', 'Requirements'] as const;

/** What each part may hold: sentences for the prose parts, points for the lists, and characters for each. */
export const SPEC_LIMITS = {
  problem: { sentences: 2, chars: 320 },
  discovery: { min: 1, max: 4, chars: 220 },
  solution: { sentences: 3, chars: 480 },
  requirements: { min: 3, max: 6, chars: 220 },
} as const;

/** The longest spec text the CLI may send: the four parts at their longest, with room for the headings. */
export const MAX_SPEC_TEXT = 4000;

/** The four parts as text. */
export interface SpecParts {
  problem: string;
  discovery: string[];
  solution: string;
  requirements: string[];
}

/** How a spec was accepted: on the page, or by the person's reply typed into the orchestrator. */
export interface SpecAcceptance {
  /** The hash of the parts that were accepted (specHash): a spec changed since is not accepted. */
  hash: string;
  /** When Bulbboard recorded the acceptance. */
  at: number;
  via: 'page' | 'chat';
  /** For 'chat': the person's reply as they typed it, which Bulbboard found in the orchestrator's transcript. */
  quote: string | null;
  /** For 'chat': when the person typed that reply. */
  messageAt: number | null;
}

export interface TaskSpec extends SpecParts {
  /** The hash of the four parts, computed by Bulbboard, never taken from a request or the file. */
  hash: string;
  /** When this version was written. A chat reply accepts it only when typed after this. */
  at: number;
  /** Who wrote this version: the orchestrator, or the page. */
  by: 'orchestrator' | 'page';
  accepted: SpecAcceptance | null;
}

/** A hash of the four parts, short enough to show: what an acceptance is bound to. */
export function specHash(parts: SpecParts): string {
  const canonical = JSON.stringify([parts.problem, parts.discovery, parts.solution, parts.requirements]);
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/** Whether the spec is accepted as it is now: an acceptance of this very text. */
export function specAccepted(spec: TaskSpec | null | undefined): boolean {
  return !!spec?.accepted && spec.accepted.hash === spec.hash && spec.hash === specHash(spec);
}

const HEADING = new RegExp(`^\\s*(?:#{1,3}\\s*)?(${SPEC_PARTS.join('|')})\\s*:?\\s*(.*)$`, 'i');
const BULLET = /^\s*(?:[-*•]|\d{1,2}[.)])\s+/;
/** One line, as a task note is kept. */
const flat = (value: string) => value.replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim();

/**
 * The spec as text, as the CLI sends it and `tasks show` prints it:
 *
 *   Problem: <at most 2 sentences>
 *   Discovery:
 *   - <point>
 *   Solution: <at most 3 sentences>
 *   Requirements:
 *   - <checkable point>
 */
export function specText(parts: SpecParts): string {
  return [
    `Problem: ${parts.problem}`,
    'Discovery:',
    ...parts.discovery.map((d) => `- ${d}`),
    `Solution: ${parts.solution}`,
    'Requirements:',
    ...parts.requirements.map((r) => `- ${r}`),
  ].join('\n');
}

/**
 * Reads the four parts from text written as specText writes it, secrets taken out first (as from a task's
 * details), then checks each part against SPEC_LIMITS. The reason when it does not fit.
 */
export function parseSpec(raw: unknown, onScrub?: ScrubSink): { parts: SpecParts } | { error: string } {
  if (typeof raw !== 'string' || raw.trim() === '') return { error: 'Give the spec: Problem, Discovery, Solution and Requirements, each under its own heading.' };
  if (raw.length > MAX_SPEC_TEXT) return { error: `A spec is at most ${MAX_SPEC_TEXT} characters; it is meant to be read in a minute.` };
  const text = scrubFor(raw, 'a task spec', onScrub);
  const found: Record<string, string[]> = {};
  let current: string | null = null;
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = HEADING.exec(line);
    if (heading) {
      current = heading[1]!.toLowerCase();
      if (found[current]) return { error: `${heading[1]} is given twice.` };
      found[current] = heading[2]!.trim() === '' ? [] : [heading[2]!];
      continue;
    }
    if (line.trim() === '') continue;
    if (current === null) return { error: 'The spec starts with its Problem: heading.' };
    found[current]!.push(line);
  }
  const missing = SPEC_PARTS.filter((p) => !found[p.toLowerCase()]);
  if (missing.length > 0) return { error: `The spec has no ${missing.join(', ')}: it has four parts, Problem, Discovery, Solution and Requirements.` };
  const prose = (lines: string[]) => flat(lines.map((l) => l.replace(BULLET, '')).join(' '));
  const points = (lines: string[]) => {
    const out: string[] = [];
    for (const line of lines) {
      if (BULLET.test(line) || out.length === 0) out.push(line.replace(BULLET, ''));
      else out[out.length - 1] += ` ${line}`;
    }
    return out.map(flat).filter((p) => p !== '');
  };
  const parts: SpecParts = {
    problem: prose(found.problem!),
    discovery: points(found.discovery!),
    solution: prose(found.solution!),
    requirements: points(found.requirements!),
  };
  const problem = checkProse('Problem', parts.problem, SPEC_LIMITS.problem);
  if (problem) return { error: problem };
  const solution = checkProse('Solution', parts.solution, SPEC_LIMITS.solution);
  if (solution) return { error: solution };
  const discovery = checkPoints('Discovery', parts.discovery, SPEC_LIMITS.discovery);
  if (discovery) return { error: discovery };
  const requirements = checkPoints('Requirements', parts.requirements, SPEC_LIMITS.requirements);
  if (requirements) return { error: requirements };
  return { parts };
}

function checkProse(name: string, value: string, limit: { sentences: number; chars: number }): string | null {
  if (value === '') return `${name} is empty.`;
  if (value.length > limit.chars) return `${name} is at most ${limit.chars} characters (${value.length} given).`;
  const sentences = sentencesOf(value).length;
  if (sentences > limit.sentences) return `${name} is at most ${limit.sentences} sentences (${sentences} given).`;
  return null;
}

function checkPoints(name: string, points: string[], limit: { min: number; max: number; chars: number }): string | null {
  if (points.length < limit.min || points.length > limit.max) return `${name} has ${limit.min} to ${limit.max} points, one per line starting with "- " (${points.length} given).`;
  const long = points.findIndex((p) => p.length > limit.chars);
  if (long !== -1) return `Each point of ${name} is at most ${limit.chars} characters (point ${long + 1} has ${points[long]!.length}).`;
  return null;
}

/** A new version of a spec: its hash computed here, not accepted. */
export function newSpec(parts: SpecParts, at: number, by: TaskSpec['by']): TaskSpec {
  return { ...parts, hash: specHash(parts), at, by, accepted: null };
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null);
const time = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v: unknown, max: number, chars: number): string[] | null =>
  Array.isArray(v) && v.length <= max && v.every((x) => typeof x === 'string' && x.length <= chars) ? (v as string[]) : null;

/**
 * A spec as the board file keeps it. The hash is computed again from the parts: an acceptance of other words
 * (a file edited by hand) is dropped, so it never stands for text nobody accepted.
 */
export function toSpec(raw: unknown): TaskSpec | null {
  if (!isRecord(raw)) return null;
  const problem = str(raw.problem, SPEC_LIMITS.problem.chars);
  const solution = str(raw.solution, SPEC_LIMITS.solution.chars);
  const discovery = list(raw.discovery, SPEC_LIMITS.discovery.max, SPEC_LIMITS.discovery.chars);
  const requirements = list(raw.requirements, SPEC_LIMITS.requirements.max, SPEC_LIMITS.requirements.chars);
  const at = time(raw.at);
  if (problem === null || solution === null || discovery === null || requirements === null || at === null) return null;
  const parts = { problem, discovery, solution, requirements };
  const hash = specHash(parts);
  const by = raw.by === 'page' ? 'page' : 'orchestrator';
  const a = raw.accepted;
  let accepted: SpecAcceptance | null = null;
  if (isRecord(a) && a.hash === hash && (a.via === 'page' || a.via === 'chat') && time(a.at) !== null) {
    accepted = { hash, at: a.at as number, via: a.via, quote: a.via === 'chat' ? str(a.quote, 500) : null, messageAt: a.via === 'chat' ? time(a.messageAt) : null };
    if (accepted.via === 'chat' && (accepted.quote === null || accepted.messageAt === null)) accepted = null;
  }
  return { ...parts, hash, at, by, accepted };
}

/** The most a fenced spec takes: the four parts at their longest, with the header and the end marker. */
export const SPEC_FENCE_BUDGET = 6000;

/**
 * The spec of task `id` as another agent gets it (an analysis, a worker, a milestone review): one line of ours
 * saying whether the person accepted this very text, then the four parts fenced as data, since the
 * orchestrator wrote them and a forged end marker in them must not end the block.
 */
export function fencedSpec(id: string, spec: TaskSpec, o: { operator: string; at?: number }): string {
  const state = specAccepted(spec)
    ? `${o.operator} accepted this spec (version ${spec.hash}) ${spec.accepted!.via === 'page' ? 'on the Bulbboard page' : 'by a reply typed into the orchestrator'}; its Requirements are what done means.`
    : `This spec (version ${spec.hash}) is not accepted by ${o.operator}: it is a draft, not what done means.`;
  const block = fence(specText(spec), { label: `the spec of task ${id}`, writtenBy: spec.by === 'page' ? o.operator : 'the orchestrator', source: 'the task board', at: o.at ?? spec.at, budget: SPEC_FENCE_BUDGET });
  return `${state}\n${block}`;
}
