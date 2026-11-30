// Who wrote a review's files. A review is one Claude Code session, the coordinator, that starts its seats as subagents,
// and the permissions of its sandbox (sessionSettings in src/review.ts) are the session's: a seat may write whatever
// the coordinator may, result.json and report.md included. So the verdict counts only when the coordinator wrote it:
// result.json and report.md (and the challenges, law-ask/) by a Write or Edit on the main branch of its transcript, a
// seat's report and its reply to a challenge by that seat only. Claude Code keeps a subagent's conversation apart,
// in <transcript>/subagents/agent-*.jsonl with isSidechain on each line (docs/claude-dependencies.md). Anything else
// makes the review fail with the reason, at once: nothing waits on a seat that failed.
import { realpathSync } from 'node:fs';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/** One write a review session made to a file of its folder. */
export interface ReviewWrite {
  /** The file, relative to the review's folder, with / between its parts. */
  file: string;
  /** By a seat (a subagent), not the coordinator. */
  sidechain: boolean;
  /** The seat's role, from the roles/<role>.md its task names; null for the coordinator or a seat whose role cannot be told. */
  role: string | null;
}

/**
 * The tools that write a file, as a transcript names them. They are the only writers a review has: its session, and so
 * each seat, starts with no shell (REVIEW_TOOLS and --restricted in sandboxArgs, src/review.ts).
 */
const WRITERS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The role a seat's task names (`<dir>/roles/<role>.md`), when it names exactly one. */
function roleIn(text: string): string | null {
  const roles = new Set([...text.matchAll(/\broles\/([\w-]{1,80})\.md\b/g)].map((m) => m[1]!));
  return roles.size === 1 ? [...roles][0]! : null;
}

/**
 * The writes in one transcript to files under `dirs` (the review's folder under each of its names) that did not come
 * back as an error (a write the sandbox denied changed nothing). `subagent`: a seat's own transcript.
 */
export function writesIn(text: string, dirs: readonly string[], subagent: boolean): ReviewWrite[] {
  const uses: Array<{ id: string; file: string; sidechain: boolean }> = [];
  const failed = new Set<string>();
  let role: string | null = null;
  let first = true;
  for (const line of text.split('\n')) {
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"') && !(subagent && first && line.includes('"user"'))) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(entry) || !isRecord(entry.message)) continue;
    const content = entry.message.content;
    const blocks = Array.isArray(content) ? content.filter(isRecord) : [];
    if (entry.type === 'user') {
      if (subagent && first) {
        first = false;
        role = roleIn(typeof content === 'string' ? content : blocks.map((b) => (typeof b.text === 'string' ? b.text : '')).join('\n'));
      }
      for (const b of blocks) if (b.type === 'tool_result' && b.is_error === true && typeof b.tool_use_id === 'string') failed.add(b.tool_use_id);
      continue;
    }
    if (entry.type !== 'assistant') continue;
    for (const b of blocks) {
      if (b.type !== 'tool_use' || typeof b.name !== 'string' || !WRITERS.has(b.name) || !isRecord(b.input)) continue;
      const raw = [b.input.file_path, b.input.notebook_path].find((v): v is string => typeof v === 'string');
      if (!raw || !path.isAbsolute(raw)) continue;
      const target = samePath(raw);
      const dir = dirs.map(samePath).find((d) => target.startsWith(`${d}${path.sep}`));
      if (!dir) continue;
      uses.push({ id: typeof b.id === 'string' ? b.id : '', file: path.relative(dir, target).split(path.sep).join('/'), sidechain: subagent || entry.isSidechain === true });
    }
  }
  // The role in the case the paths are compared in.
  const seat = role !== null && (process.platform === 'darwin' || process.platform === 'win32') ? role.toLowerCase() : role;
  return uses.filter((u) => !failed.has(u.id)).map((u) => ({ file: u.file, sidechain: u.sidechain, role: u.sidechain ? seat : null }));
}

/**
 * A path as the file system finds it: the links of the part that exists resolved, and in one case on macOS and Windows,
 * whose disks do not tell RESULT.JSON from result.json.
 */
function samePath(p: string): string {
  const rest: string[] = [];
  let at = path.resolve(p);
  let real = at;
  for (;;) {
    try {
      real = path.join(realpathSync(at), ...rest.reverse());
      break;
    } catch {
      const parent = path.dirname(at);
      if (parent === at) break;
      rest.push(path.basename(at));
      at = parent;
    }
  }
  return process.platform === 'darwin' || process.platform === 'win32' ? real.toLowerCase() : real;
}

/** What a seat may write: its own report, and its own reply to a challenge. */
const seatMay = (w: ReviewWrite) => w.role !== null && (w.file === `reports/${w.role}.md` || w.file === `challenge/${w.role}.reply.md`);

/**
 * Why the review's verdict does not count, or null when it does: a seat wrote a file that is not its own, or
 * result.json (or report.md, when it is there) has no write on the coordinator's main branch.
 */
export function authorProblem(writes: readonly ReviewWrite[], has: { report: boolean }): string | null {
  const stray = writes.find((w) => w.sidechain && !seatMay(w));
  if (stray) return `${stray.file} was written by a seat${stray.role ? ` (${stray.role})` : ''}, not by the review's own session, so its verdict does not count`;
  const byCoordinator = (file: string) => writes.some((w) => !w.sidechain && w.file === file);
  if (!byCoordinator('result.json')) return "result.json was not written by the review's own session, so its verdict does not count";
  if (has.report && !byCoordinator('report.md')) return "report.md was not written by the review's own session, so its verdict does not count";
  return null;
}

/**
 * What a transcript held, by its path, size and time: a review's transcripts are read again only when they grew. The
 * MAX_CACHED most recently read are kept: a settled review's are not read again, so they leave first.
 */
const cache = new Map<string, { size: number; mtimeMs: number; writes: ReviewWrite[] }>();
export const MAX_CACHED = 400;

/** How many transcripts the cache holds now. */
export const cachedTranscripts = (): number => cache.size;

async function cachedWrites(file: string, dirs: readonly string[], subagent: boolean): Promise<ReviewWrite[]> {
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return [];
  const key = `${file}\0${dirs.join('\0')}`;
  const kept = cache.get(key);
  cache.delete(key);
  const fresh = kept && kept.size === info.size && kept.mtimeMs === info.mtimeMs ? kept : null;
  const writes = fresh ? fresh.writes : writesIn(await readFile(file, 'utf8').catch(() => ''), dirs, subagent);
  cache.set(key, { size: info.size, mtimeMs: info.mtimeMs, writes });
  for (const old of cache.keys()) {
    if (cache.size <= MAX_CACHED) break;
    cache.delete(old);
  }
  return writes;
}

const files = (dir: string, ext: string) => readdir(dir).then((names) => names.filter((n) => n.endsWith(ext)).map((n) => path.join(dir, n)), () => [] as string[]);

/**
 * Every write of the sessions that ran in the review's folder `dir`: its transcripts in Claude Code's project folder
 * for that folder (under each of its names), each with its subagents' transcripts.
 */
export async function reviewWrites(projectsDir: string, dir: string): Promise<ReviewWrite[]> {
  const dirs = [...new Set([path.resolve(dir), await realpath(dir).catch(() => path.resolve(dir))])];
  const writes: ReviewWrite[] = [];
  for (const folder of new Set(dirs.map((d) => path.join(projectsDir, d.replace(/[^A-Za-z0-9]/g, '-'))))) {
    for (const main of await files(folder, '.jsonl')) {
      writes.push(...(await cachedWrites(main, dirs, false)));
      for (const sub of await files(path.join(main.replace(/\.jsonl$/, ''), 'subagents'), '.jsonl')) writes.push(...(await cachedWrites(sub, dirs, true)));
    }
  }
  return writes;
}
