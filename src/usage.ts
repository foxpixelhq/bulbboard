import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { isRecord } from './parsers/errors.ts';
import { writeAtomically } from './store.ts';

/**
 * Which agents, skills and slash commands sessions used lately, counted from the transcripts Claude Code
 * keeps in ~/.claude/projects/<folder>/<session>.jsonl. A transcript is read as a stream (one is over
 * 100 MB) and only names, counts and times leave this file: no line of a transcript is kept or returned.
 *
 * The result for each transcript is cached by size and time (a file that only grew is read from where
 * the last read ended), so a refresh costs the files that changed, not the 1 GB behind them.
 */

export type UsageKind = 'agent' | 'skill' | 'command';

/** How often one name was used with one working folder, in the window. */
export interface UsageEntry {
  kind: UsageKind;
  name: string;
  /** The "cwd" the session had when it used it. */
  cwd: string;
  count: number;
  /** When it was used last (epoch ms); this is also set for uses just outside the window. */
  last: number;
}

export interface UsageScan {
  entries: UsageEntry[];
  /** Transcripts looked at (written within the window). */
  files: number;
  /** Bytes read from disk by this scan; 0 when every file was cached. */
  bytesRead: number;
  /** Transcripts that were read at all (new, grown or changed). */
  filesRead: number;
}

export interface UsageOptions {
  projectsDir: string;
  cacheFile: string;
  now: number;
  days: number;
}

const VERSION = 1;
const DAY_MS = 86_400_000;
const CHUNK = 1024 * 1024;
const HEAD_BYTES = 512;
const MAX_NAME = 100;
const MAX_CWD = 400;

interface Counter {
  /** Uses per UTC day number. */
  days: Record<string, number>;
  last: number;
}

interface FileRecord {
  size: number;
  mtimeMs: number;
  /** Bytes up to and including the last complete line that was read. */
  offset: number;
  /** The file's first bytes, hex: a different one means the file was replaced, not appended to. */
  head: string;
  counters: Record<string, Counter>;
}

interface CacheFile {
  version: number;
  files: Record<string, FileRecord>;
}

const KEY_SEPARATOR = '\u0000';
const AGENT_TOOLS = new Set(['Agent', 'Task']);
// A line is parsed only if it could hold one of these; the check runs on the raw bytes.
const MARKERS = ['"name":"Agent"', '"name":"Task"', '"name":"Skill"', '<command-name>'].map((m) => Buffer.from(m));
const COMMAND = /^\s*<command-name>\s*\/?([^<\s]+)\s*<\/command-name>/;

/** A name as plain, short text; null when it is not text or empty. */
function cleanName(value: unknown, max = MAX_NAME): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/^\//, '');
  if (name === '' || name.length > max || /[\x00-\x1f\x7f]/.test(name)) return null;
  return name;
}

/** What one parsed transcript line used, as [kind, name]; null for a line that used nothing. */
function usesIn(entry: Record<string, unknown>): Array<[UsageKind, string]> {
  const message = entry.message;
  if (!isRecord(message)) return [];
  const uses: Array<[UsageKind, string]> = [];
  if (entry.type === 'assistant' && Array.isArray(message.content)) {
    for (const block of message.content) {
      if (!isRecord(block) || block.type !== 'tool_use' || typeof block.name !== 'string' || !isRecord(block.input)) continue;
      if (AGENT_TOOLS.has(block.name)) {
        const type = block.input.subagent_type;
        const name = type === undefined ? 'general-purpose' : cleanName(type);
        if (name) uses.push(['agent', name]);
      } else if (block.name === 'Skill') {
        const name = cleanName(block.input.skill);
        if (name) uses.push(['skill', name]);
      }
    }
  } else if (entry.type === 'user') {
    // A command the person typed: the message is only the command tags, or starts with them.
    const first = typeof message.content === 'string' ? message.content : Array.isArray(message.content) && isRecord(message.content[0]) && message.content[0].type === 'text' ? message.content[0].text : null;
    const command = typeof first === 'string' ? COMMAND.exec(first) : null;
    const name = command ? cleanName(command[1]) : null;
    if (name) uses.push(['command', name]);
  }
  return uses;
}

function addUse(counters: Record<string, Counter>, kind: UsageKind, name: string, cwd: string, at: number): void {
  const key = [kind, name, cwd].join(KEY_SEPARATOR);
  const counter = (counters[key] ??= { days: {}, last: 0 });
  const day = String(Math.floor(at / DAY_MS));
  counter.days[day] = (counter.days[day] ?? 0) + 1;
  if (at > counter.last) counter.last = at;
}

/** Reads a transcript from `from` on, line by line; returns the offset after the last complete line and the bytes read. */
async function readLines(file: string, from: number, size: number, onLine: (line: Buffer) => void): Promise<{ offset: number; bytes: number }> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    let position = from;
    let offset = from;
    let pending: Buffer[] = [];
    while (position < size) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(CHUNK, size - position), position);
      if (bytesRead === 0) break;
      position += bytesRead;
      const chunk = buffer.subarray(0, bytesRead);
      let start = 0;
      for (;;) {
        const end = chunk.indexOf(10, start);
        if (end === -1) break;
        const line = pending.length ? Buffer.concat([...pending, chunk.subarray(start, end)]) : chunk.subarray(start, end);
        pending = [];
        offset += line.length + 1;
        onLine(line);
        start = end + 1;
      }
      if (start < bytesRead) pending.push(Buffer.from(chunk.subarray(start)));
    }
    return { offset, bytes: position - from };
  } finally {
    await handle.close();
  }
}

async function readHead(file: string, size: number): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(HEAD_BYTES, size));
    await handle.read(buffer, 0, buffer.length, 0);
    return buffer.toString('hex');
  } finally {
    await handle.close();
  }
}

async function loadCache(file: string): Promise<CacheFile> {
  const read: unknown = await readFile(file, 'utf8').then((text) => JSON.parse(text) as unknown).catch(() => null);
  if (isRecord(read) && read.version === VERSION && isRecord(read.files)) return read as unknown as CacheFile;
  return { version: VERSION, files: {} };
}

/** Every transcript under projectsDir (one folder per project, the sessions directly in it), written since `since`. */
async function listTranscripts(projectsDir: string, since: number): Promise<Array<{ file: string; size: number; mtimeMs: number }>> {
  const found: Array<{ file: string; size: number; mtimeMs: number }> = [];
  let folders;
  try {
    folders = await readdir(projectsDir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const folder of folders) {
    if (!folder.isDirectory()) continue;
    let names;
    try {
      names = await readdir(path.join(projectsDir, folder.name));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const file = path.join(projectsDir, folder.name, name);
      try {
        const info = await stat(file);
        if (info.isFile() && info.mtimeMs >= since) found.push({ file, size: info.size, mtimeMs: info.mtimeMs });
      } catch {
        // Gone since the listing.
      }
    }
  }
  return found;
}

/** What `file` used: from the cache when it is unchanged, from where the last read ended when it grew, else from the start. */
async function readTranscript(entry: { file: string; size: number; mtimeMs: number }, cached: FileRecord | undefined): Promise<{ record: FileRecord; bytes: number; read: boolean }> {
  const { file, size, mtimeMs } = entry;
  if (cached && cached.size === size && cached.mtimeMs === mtimeMs) return { record: cached, bytes: 0, read: false };
  const head = await readHead(file, size);
  const grew = cached !== undefined && size >= cached.offset && head.startsWith(cached.head) && cached.offset > 0;
  const record: FileRecord = grew ? { ...cached, counters: structuredClone(cached.counters) } : { size, mtimeMs, offset: 0, head, counters: {} };
  let lastCwd = '';
  const { offset, bytes } = await readLines(file, grew ? cached.offset : 0, size, (line) => {
    if (!MARKERS.some((m) => line.includes(m))) return;
    let entry: unknown;
    try {
      entry = JSON.parse(line.toString('utf8'));
    } catch {
      return; // Not a whole JSON line.
    }
    if (!isRecord(entry)) return;
    const uses = usesIn(entry);
    if (uses.length === 0) return;
    const cwd = typeof entry.cwd === 'string' ? entry.cwd.slice(0, MAX_CWD) : lastCwd;
    lastCwd = cwd || lastCwd;
    const at = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
    if (Number.isNaN(at)) return;
    for (const [kind, name] of uses) addUse(record.counters, kind, name, cwd, at);
  });
  record.size = size;
  record.mtimeMs = mtimeMs;
  record.head = head;
  record.offset = offset;
  return { record, bytes, read: true };
}

/** The uses in the last `days` days, summed over every transcript written in that time. */
export async function scanUsage(options: UsageOptions): Promise<UsageScan> {
  const { projectsDir, cacheFile, now, days } = options;
  const firstDay = Math.floor((now - days * DAY_MS) / DAY_MS);
  const transcripts = await listTranscripts(projectsDir, now - days * DAY_MS);
  const cache = await loadCache(cacheFile);
  const next: CacheFile = { version: VERSION, files: {} };
  let bytesRead = 0;
  let filesRead = 0;
  for (const transcript of transcripts) {
    try {
      const read = await readTranscript(transcript, cache.files[transcript.file]);
      next.files[transcript.file] = read.record;
      bytesRead += read.bytes;
      if (read.read) filesRead++;
    } catch {
      // Unreadable (iCloud, permissions, gone): leave it out this time.
    }
  }
  if (filesRead > 0 || Object.keys(cache.files).length !== Object.keys(next.files).length) {
    await writeAtomically(cacheFile, JSON.stringify(next)).catch(() => undefined);
  }

  const total = new Map<string, UsageEntry>();
  for (const record of Object.values(next.files)) {
    for (const [key, counter] of Object.entries(record.counters)) {
      let count = 0;
      for (const [day, n] of Object.entries(counter.days)) if (Number(day) >= firstDay) count += n;
      if (count === 0) continue;
      const [kind, name, cwd] = key.split(KEY_SEPARATOR) as [UsageKind, string, string];
      const entry = total.get(key) ?? { kind, name, cwd, count: 0, last: 0 };
      entry.count += count;
      entry.last = Math.max(entry.last, counter.last);
      total.set(key, entry);
    }
  }
  return { entries: [...total.values()], files: transcripts.length, bytesRead, filesRead };
}
