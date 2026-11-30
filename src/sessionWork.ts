import { type FileHandle, lstat, open, readdir } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import path from 'node:path';
import { NO_WORK, ShellTracker, type SessionWork, type WorkAgent, agentStartedAt, outputTokens, parseAgentMeta } from './parsers/work.ts';

/** A transcript is read in the first scan from this far back from its end; what is further back is not found. */
export const FIRST_SCAN_BYTES = 8 * 1024 * 1024;
export const CHUNK_BYTES = 1024 * 1024;
/** A subagent's meta file is a few hundred bytes; one bigger than this is not read. */
export const META_BYTES = 16 * 1024;
/**
 * A subagent with no `finished` flag whose own transcript was not written to for this long does not count:
 * Claude Code versions before 2.1.3xx never wrote the flag, and a session that was killed leaves its subagents
 * unfinished. A running one writes at every step.
 */
const QUIET_MS = 2 * 60 * 60 * 1000;
const HEAD_BYTES = 8 * 1024;
/** A partial line kept between two chunks is dropped beyond this: no line read here is that long. */
const MAX_PARTIAL = 1024 * 1024;

interface AgentCache {
  /** The meta file said finished: it is not looked at again. */
  finished: boolean;
  type: string;
  description: string;
  startedAt: number | null;
  offset: number;
  rest: string;
  decoder: StringDecoder;
  seen: Map<string, number>;
  tokens: number;
}

/**
 * Reads `size - from` bytes of the file in chunks of CHUNK_BYTES and hands each decoded chunk to `take`; a
 * multibyte character cut at the end of a chunk is completed by the next. Returns where it stopped.
 */
async function readChunks(handle: FileHandle, from: number, size: number, decoder: StringDecoder, take: (text: string) => void): Promise<number> {
  const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, Math.max(0, size - from)));
  let offset = from;
  while (offset < size) {
    const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
    if (bytesRead === 0) break;
    take(decoder.write(buffer.subarray(0, bytesRead)));
    offset += bytesRead;
  }
  return offset;
}

/** A regular file's stats; null for anything else (a link is not followed), and for a file that is not there. */
async function regularFile(file: string) {
  try {
    const info = await lstat(file);
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

/**
 * Reads a session's running subagents and background shells from its files, keeping what it learned per
 * file so a poll reads only what was appended (a transcript only grows), never a finished subagent again and
 * never a quiet one that did not change. No file is read whole and a link is not followed.
 * `transcript` is the session's main transcript: its subagents are in the folder named like it, without ".jsonl".
 */
export class WorkReader {
  #shells = new Map<string, { offset: number; tracker: ShellTracker; decoder: StringDecoder }>();
  #agents = new Map<string, AgentCache>();
  /** How many meta files were opened; tests read it to see that a quiet or finished subagent is not read again. */
  metaReads = 0;

  async read(transcript: string, now = Date.now()): Promise<SessionWork> {
    const [agents, shells] = await Promise.all([
      this.#readAgents(path.join(transcript.replace(/\.jsonl$/, ''), 'subagents'), now).catch(() => []),
      this.#readShells(transcript).catch(() => []),
    ]);
    return agents.length === 0 && shells.length === 0 ? NO_WORK : { agents, shells };
  }

  async #readAgents(dir: string, now: number): Promise<WorkAgent[]> {
    let names: string[];
    try {
      if (!(await lstat(dir)).isDirectory()) return [];
      names = (await readdir(dir)).filter((n) => n.startsWith('agent-') && n.endsWith('.meta.json'));
    } catch {
      return [];
    }
    const running: WorkAgent[] = [];
    for (const name of names) {
      const id = name.slice('agent-'.length, -'.meta.json'.length);
      const key = path.join(dir, name);
      let cache = this.#agents.get(key);
      if (cache?.finished) continue;
      // The transcript first: its mtime tells a quiet agent without reading the meta file at all.
      const file = path.join(dir, `agent-${id}.jsonl`);
      const info = await regularFile(file);
      if (!info) continue;
      if (now - info.mtimeMs > QUIET_MS) continue;
      const meta = await this.#meta(key);
      if (!meta) continue;
      if (!cache) {
        cache = this.#fresh(meta);
        this.#agents.set(key, cache);
      }
      cache.finished = meta.finished === true;
      if (cache.finished) continue;
      await this.#advance(cache, file, info.size);
      running.push({ id, type: cache.type, description: cache.description, startedAt: cache.startedAt, tokens: cache.tokens });
    }
    return running;
  }

  #fresh(meta: { type: string; description: string }): AgentCache {
    return { finished: false, type: meta.type, description: meta.description, startedAt: null, offset: 0, rest: '', decoder: new StringDecoder('utf8'), seen: new Map(), tokens: 0 };
  }

  /** The meta file, when it is a regular file of at most META_BYTES; null otherwise. */
  async #meta(file: string) {
    const info = await regularFile(file);
    if (!info || info.size > META_BYTES) return null;
    this.metaReads++;
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(info.size);
      const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
      return parseAgentMeta(buffer.subarray(0, bytesRead).toString('utf8'));
    } finally {
      await handle.close();
    }
  }

  /**
   * Reads what was appended to a subagent's transcript: its start (once) and the tokens it wrote. The first
   * read starts FIRST_SCAN_BYTES before the end, so tokens of a longer transcript are those of its last part.
   */
  async #advance(cache: AgentCache, file: string, size: number): Promise<void> {
    if (size < cache.offset) Object.assign(cache, { offset: 0, rest: '', seen: new Map(), decoder: new StringDecoder('utf8'), tokens: 0 });
    const handle = await open(file, 'r');
    try {
      if (cache.startedAt === null) {
        const head = Buffer.alloc(Math.min(size, HEAD_BYTES));
        await handle.read(head, 0, head.length, 0);
        cache.startedAt = agentStartedAt(head.toString('utf8'));
      }
      const from = cache.offset === 0 ? Math.max(0, size - FIRST_SCAN_BYTES) : cache.offset;
      cache.offset = await readChunks(handle, from, size, cache.decoder, (text) => {
        // Only whole lines count: the end of a chunk may cut one, and the rest of it comes with the next.
        const joined = cache.rest + text;
        const end = joined.lastIndexOf('\n');
        if (end === -1) cache.rest = joined.length > MAX_PARTIAL ? '' : joined;
        else {
          cache.tokens = outputTokens(joined.slice(0, end + 1), cache.seen);
          cache.rest = joined.length - end - 1 > MAX_PARTIAL ? '' : joined.slice(end + 1);
        }
      });
    } finally {
      await handle.close();
    }
  }

  async #readShells(transcript: string) {
    const info = await regularFile(transcript);
    if (!info) {
      this.#shells.delete(transcript);
      return [];
    }
    let state = this.#shells.get(transcript);
    if (state && info.size < state.offset) state = undefined;
    if (!state) {
      state = { offset: Math.max(0, info.size - FIRST_SCAN_BYTES), tracker: new ShellTracker(), decoder: new StringDecoder('utf8') };
      this.#shells.set(transcript, state);
    }
    if (info.size > state.offset) {
      const handle = await open(transcript, 'r');
      try {
        state.offset = await readChunks(handle, state.offset, info.size, state.decoder, (text) => state.tracker.feed(text));
      } finally {
        await handle.close();
      }
    }
    return state.tracker.shells;
  }

  /** Forget transcripts that are no longer read, so the maps do not grow forever. */
  keepOnly(transcripts: Set<string>): void {
    for (const file of this.#shells.keys()) if (!transcripts.has(file)) this.#shells.delete(file);
    const dirs = [...transcripts].map((f) => path.join(f.replace(/\.jsonl$/, ''), 'subagents') + path.sep);
    for (const key of this.#agents.keys()) if (!dirs.some((d) => key.startsWith(d))) this.#agents.delete(key);
  }
}
