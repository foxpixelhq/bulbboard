import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { ParseError, isRecord, str } from './parsers/errors.ts';
import { type Hits, type ScrubSink, scrub } from './scrub.ts';
import { serialPer } from './serial.ts';
import { type Write, writeAtomically } from './store.ts';

export const FINDING_TYPES = ['bug', 'ux', 'security', 'test-gap', 'tech-debt'] as const;
/** 'ticketed' is what other tools write for a finding they turned into a ticket: closed here, like done. */
export const FINDING_STATUSES = ['new', 'proposed', 'accepted', 'dropped', 'done', 'ticketed'] as const;
export type FindingType = (typeof FINDING_TYPES)[number];
export type FindingStatus = (typeof FINDING_STATUSES)[number];

export interface Finding {
  file: string;
  type: FindingType;
  title: string;
  repo: string | null;
  /** Usually file:line. */
  place: string | null;
  evidence: string;
  foundBy: { session: string | null; task: string | null };
  status: FindingStatus;
  createdAt: string | null;
  /** Other files with the same type, repo and place. */
  duplicates: string[];
}

/** A finding as /api/state sends it: evidence cut to EVIDENCE_PREVIEW characters; findings.read gives it whole. */
export type FindingView = Finding & { evidenceCut: boolean };

/**
 * Types of finding that stay in their repo. /api/state never carries one: it has only how many are open in each repo
 * (keptCounts), and findings.read gives them whole for one repo chosen (findingsOfRepo). So a view of every repo can
 * only count them, whatever page draws it.
 */
export const LOCAL_FINDING_TYPES: readonly FindingType[] = ['security'];
export const isLocalFinding = (f: Pick<Finding, 'type'>) => LOCAL_FINDING_TYPES.includes(f.type);

/** How many open local findings a repo has, as /api/state sends it (`repo` as the finding names it: a name, a path or none). */
export interface KeptCount {
  repo: string | null;
  count: number;
}

/** The open local findings, counted per repo; the repos in the order they first appear. */
export function keptCounts(findings: Finding[]): KeptCount[] {
  const counts = new Map<string | null, number>();
  for (const f of findings) if (isLocalFinding(f) && isOpenFinding(f)) counts.set(f.repo, (counts.get(f.repo) ?? 0) + 1);
  return [...counts].map(([repo, count]) => ({ repo, count }));
}

/**
 * The local findings of one repo, whole and of every status. `refs` are the names the repo goes by (its path and its
 * name), or null for the findings in no repo.
 */
export function findingsOfRepo(findings: Finding[], refs: readonly string[] | null): Finding[] {
  return findings.filter((f) => isLocalFinding(f) && (refs === null ? f.repo === null : f.repo !== null && refs.includes(f.repo)));
}

/** Characters of evidence each finding carries in /api/state; the page asks for the rest when it shows one. */
export const EVIDENCE_PREVIEW = 500;

/** Still to decide or to do. Done and dropped findings stay on disk, out of /api/state. */
export const isOpenFinding = (f: Pick<Finding, 'status'>) => f.status === 'new' || f.status === 'proposed' || f.status === 'accepted';

export function findingView(f: Finding): FindingView {
  const chars = [...f.evidence];
  return chars.length > EVIDENCE_PREVIEW ? { ...f, evidence: chars.slice(0, EVIDENCE_PREVIEW).join(''), evidenceCut: true } : { ...f, evidenceCut: false };
}

export interface FindingsResult {
  dir: string;
  exists: boolean;
  findings: Finding[];
  /** Files that were refused, with the reason. */
  invalid: Array<{ file: string; reason: string }>;
}

/** Only plain file names, so a request can never point outside the findings folder. */
export const FINDING_FILE = /^[\w.-]+\.json$/;

/**
 * `text` of a finding file read as a Finding. A secret in its title, place or evidence is replaced by a marker
 * (src/scrub.ts) and counted in `hits` when one is given: a session wrote the file, Bulbboard shows it and
 * the orchestrator reads it.
 */
export function parseFinding(file: string, text: string, hits?: Hits): Finding {
  const where = `finding ${file}`;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ParseError(where, 'not valid JSON');
  }
  if (!isRecord(raw)) throw new ParseError(where, 'expected a JSON object');
  const type = raw.type;
  if (typeof type !== 'string' || !(FINDING_TYPES as readonly string[]).includes(type)) {
    throw new ParseError(where, `"type" must be one of ${FINDING_TYPES.join(', ')}`);
  }
  const title = str(raw.title);
  if (!title) throw new ParseError(where, '"title" is missing');
  const evidence = Array.isArray(raw.evidence)
    ? raw.evidence.filter((e): e is string => typeof e === 'string' && e.trim() !== '').join('\n')
    : (str(raw.evidence) ?? '');
  if (evidence.trim() === '') throw new ParseError(where, 'no evidence, so it is not accepted');
  const status = raw.status ?? 'new';
  if (typeof status !== 'string' || !(FINDING_STATUSES as readonly string[]).includes(status)) {
    throw new ParseError(where, `"status" must be one of ${FINDING_STATUSES.join(', ')}`);
  }
  const foundBy = isRecord(raw.foundBy) ? raw.foundBy : {};
  const clean = (value: string | null): string | null => {
    if (value === null) return null;
    const out = scrub(value);
    for (const [kind, n] of Object.entries(out.hits)) if (hits) hits[kind] = (hits[kind] ?? 0) + n;
    return out.text;
  };
  return {
    file,
    type: type as FindingType,
    title: clean(title)!.slice(0, 300),
    repo: str(raw.repo),
    place: clean(str(raw.place)),
    evidence: clean(evidence)!,
    foundBy: { session: str(foundBy.session), task: str(foundBy.task) },
    status: status as FindingStatus,
    createdAt: str(raw.createdAt),
    duplicates: [],
  };
}

export function readFindings(dir: string): Promise<FindingsResult> {
  return new FindingsReader().read(dir);
}

/** One parsed file, kept until its modification time or size changes. */
type Parsed = { mtimeMs: number; size: number; finding: Finding } | { mtimeMs: number; size: number; reason: string };

/**
 * Reads the findings folder again and again, parsing a file only when its modification time or size
 * changed since the last read: each read costs a stat per file, not a read and a parse.
 */
export class FindingsReader {
  #parsed = new Map<string, Parsed>();
  #onScrub: ScrubSink | undefined;
  #write: Write;

  /**
   * `onScrub` hears of the secrets taken out of a file, once each time the file is parsed. A file that had
   * one is rewritten without it (`write`), so the secret leaves the disk and the orchestrator, which reads
   * the file itself, never meets it.
   */
  constructor(onScrub?: ScrubSink, write: Write = writeAtomically) {
    this.#onScrub = onScrub;
    this.#write = write;
  }

  async read(dir: string): Promise<FindingsResult> {
    let names: string[];
    try {
      names = (await readdir(dir)).filter((n) => FINDING_FILE.test(n)).sort();
    } catch {
      this.#parsed.clear();
      return { dir, exists: false, findings: [], invalid: [] };
    }
    const findings: Finding[] = [];
    const invalid: FindingsResult['invalid'] = [];
    const seen = new Set<string>();
    for (const file of names) {
      const full = path.join(dir, file);
      seen.add(full);
      const parsed = await this.#parse(full, file);
      if (!parsed) continue;
      if ('finding' in parsed) findings.push({ ...parsed.finding, duplicates: [] });
      else invalid.push({ file, reason: parsed.reason });
    }
    for (const full of [...this.#parsed.keys()]) if (!seen.has(full)) this.#parsed.delete(full);
    markDuplicates(findings);
    return { dir, exists: true, findings, invalid };
  }

  /** null when the file went between readdir and stat. */
  async #parse(full: string, file: string): Promise<Parsed | null> {
    const info = await stat(full).catch(() => null);
    if (!info) return null;
    const known = this.#parsed.get(full);
    if (known && known.mtimeMs === info.mtimeMs && known.size === info.size) return known;
    let parsed: Parsed;
    try {
      const hits: Hits = {};
      parsed = { mtimeMs: info.mtimeMs, size: info.size, finding: parseFinding(file, await readFile(full, 'utf8'), hits) };
      this.#onScrub?.(`finding ${file}`, hits);
      if (Object.keys(hits).length > 0) await healFinding(path.dirname(full), file, this.#write);
    } catch (err) {
      parsed = { mtimeMs: info.mtimeMs, size: info.size, reason: (err as Error).message.replace(/^finding \S+: /, '') };
    }
    this.#parsed.set(full, parsed);
    return parsed;
  }
}

/** Other files with the same type, repo and place, on each finding. */
function markDuplicates(findings: Finding[]): void {
  const groups = new Map<string, string[]>();
  for (const f of findings) {
    if (!f.repo || !f.place) continue;
    const key = `${f.type}|${f.repo.toLowerCase()}|${f.place.toLowerCase()}`;
    groups.set(key, [...(groups.get(key) ?? []), f.file]);
  }
  for (const f of findings) {
    if (!f.repo || !f.place) continue;
    const same = groups.get(`${f.type}|${f.repo.toLowerCase()}|${f.place.toLowerCase()}`) ?? [];
    f.duplicates = same.filter((other) => other !== f.file);
  }
}

/** One finding read whole from disk, for the page's detail (its evidence uncut). */
export async function readFinding(dir: string, file: string): Promise<Finding | { error: string }> {
  if (!FINDING_FILE.test(file)) return { error: 'That is not a finding file name.' };
  let text: string;
  try {
    text = await readFile(path.join(dir, file), 'utf8');
  } catch {
    return { error: 'That finding no longer exists.' };
  }
  try {
    return parseFinding(file, text);
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** One queue per finding file: two status changes of one finding at once run one after the other. */
const statusChanges = serialPer<string>();

/**
 * Rewrites only "status" and "updatedAt", keeping every other field the session wrote. Changes to the
 * same file wait for each other, so each starts from what the one before wrote; the write is atomic.
 */
export function setFindingStatus(dir: string, file: string, status: string, write: Write = writeAtomically, onScrub?: ScrubSink): Promise<string | null> {
  return statusChanges(path.join(dir, file), () => changeStatus(dir, file, status, write, onScrub));
}

/** Every text in a parsed JSON value scrubbed (src/scrub.ts), the other values as they are. */
function scrubJson(value: unknown, hits: Hits): unknown {
  if (typeof value === 'string') {
    const out = scrub(value);
    for (const [kind, n] of Object.entries(out.hits)) hits[kind] = (hits[kind] ?? 0) + n;
    return out.text;
  }
  if (Array.isArray(value)) return value.map((v) => scrubJson(v, hits));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrubJson(v, hits)]));
  return value;
}

/**
 * Rewrites a finding file with every text in it scrubbed and nothing else changed (no status, no updatedAt),
 * and only when there was a secret in it. Goes through the same queue as a status change, and reads the file
 * again inside it, so what a session or a status change wrote a moment ago is not overwritten.
 */
function healFinding(dir: string, file: string, write: Write): Promise<void> {
  return statusChanges(path.join(dir, file), async () => {
    try {
      const raw: unknown = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
      const hits: Hits = {};
      const clean = scrubJson(raw, hits);
      if (Object.keys(hits).length > 0) await write(path.join(dir, file), `${JSON.stringify(clean, null, 2)}\n`);
    } catch {
      // The file went, or is not JSON any more: nothing to rewrite.
    }
  });
}

async function changeStatus(dir: string, file: string, status: string, write: Write, onScrub?: ScrubSink): Promise<string | null> {
  if (!FINDING_FILE.test(file)) return 'That is not a finding file name.';
  if (!(FINDING_STATUSES as readonly string[]).includes(status)) return `Status must be one of ${FINDING_STATUSES.join(', ')}.`;
  const full = path.join(dir, file);
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(full, 'utf8'));
  } catch {
    return 'That finding no longer exists or is not valid JSON.';
  }
  if (!isRecord(raw)) return 'That finding is not a JSON object.';
  // The file is rewritten here, so this is where a secret a session left in it leaves the disk.
  const hits: Hits = {};
  const clean = scrubJson(raw, hits) as Record<string, unknown>;
  clean.status = status;
  clean.updatedAt = new Date().toISOString();
  await write(full, `${JSON.stringify(clean, null, 2)}\n`);
  onScrub?.(`finding ${file}`, hits);
  return null;
}

