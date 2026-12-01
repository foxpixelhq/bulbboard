// How each background session Bulbboard started was started: as a worker, a read-only worker, or with no
// brief. Kept at the start, in Bulbboard's own folder, and read on every resume, so a read-only worker
// never comes back without its guard: not because its transcript is gone, cut or rewritten (the worker
// can reach that file with the shell), as reading the kind from the transcript alone would allow.
//
// A start knows only the short id `claude --bg` printed; the conversation id joins the entry at the first
// resume that finds it by that id, and every later resume (under a new short id) finds it by the conversation.
import { readFile } from 'node:fs/promises';
import { plainBranch, sameBranch } from './refGuard.ts';
import { type Write, writeAtomically } from './store.ts';
import type { BriefKind } from './workerSettings.ts';

export type WorkerKind = BriefKind | 'none';
const KINDS: readonly WorkerKind[] = ['worker', 'read-only', 'none'];

interface Entry {
  /** The short id the start printed. */
  id: string;
  /** The conversation, once a resume has seen it; null before. */
  sessionId: string | null;
  kind: WorkerKind;
  at: number;
  /**
   * The worker's own branch and its repo's common git folder: those of the linked worktree the server first saw the
   * session work in (pinBranch), kept for good, so a later checkout of another branch does not make that one its own
   * (src/refGuard.ts). Absent until then.
   */
  branch?: string;
  common?: string;
  /**
   * The repo a worker was started in (its common git folder, '' outside a repo) and the branches it had then, kept at
   * the start: none of them is ever pinned as the worker's own. Absent on entries kept before this was recorded.
   */
  repoAtStart?: string;
  branchesAtStart?: string[];
  /**
   * What origin named at the start, fetch and push, each URL as its github.com `owner/repo` (null for one of another
   * host): `bulbboard push-branch` pushes only while origin still names the same (src/pushBranch.ts). Absent on
   * entries kept before this was recorded, and for a start outside a repo.
   */
  originAtStart?: OriginRepos;
}

/** The URLs of origin, fetch and push, each as its github.com `owner/repo`, or null for one of another host. */
export interface OriginRepos {
  fetch: (string | null)[];
  push: (string | null)[];
}

/** What a worker's start found in its repo: the common git folder ('' outside a repo), its local branches and origin. */
export interface StartRepo {
  common: string;
  branches: string[];
  origin?: OriginRepos;
}

const REPO_NAME = /^[\w-]+\/[\w.-]+$/;
const repoList = (v: unknown): (string | null)[] | null =>
  Array.isArray(v) && v.length <= 20 && v.every((r) => r === null || (typeof r === 'string' && REPO_NAME.test(r))) ? (v as (string | null)[]) : null;

/** origin's repos as kept in the file, or null when they are not that shape. */
function toOrigin(v: unknown): OriginRepos | null {
  if (typeof v !== 'object' || v === null) return null;
  const fetch = repoList((v as Record<string, unknown>).fetch);
  const push = repoList((v as Record<string, unknown>).push);
  return fetch && push ? { fetch: [...fetch], push: [...push] } : null;
}

/** The most entries kept, newest first: a few months of starts, and a small file. */
export const MAX_KINDS = 5000;
const ID = /^[\w-]{1,80}$/;

function toEntry(v: unknown): Entry | null {
  if (typeof v !== 'object' || v === null) return null;
  const e = v as Record<string, unknown>;
  if (typeof e.id !== 'string' || !ID.test(e.id) || !KINDS.includes(e.kind as WorkerKind) || typeof e.at !== 'number') return null;
  if (!(e.sessionId === null || (typeof e.sessionId === 'string' && ID.test(e.sessionId)))) return null;
  const pinned = typeof e.branch === 'string' && typeof e.common === 'string' ? { branch: e.branch, common: e.common } : {};
  const branches = Array.isArray(e.branchesAtStart) && e.branchesAtStart.every((b) => typeof b === 'string') ? (e.branchesAtStart as string[]) : null;
  const start = typeof e.repoAtStart === 'string' && branches ? { repoAtStart: e.repoAtStart, branchesAtStart: branches } : {};
  const origin = toOrigin(e.originAtStart);
  return { id: e.id, sessionId: e.sessionId as string | null, kind: e.kind as WorkerKind, at: e.at, ...pinned, ...start, ...(origin ? { originAtStart: origin } : {}) };
}

export class WorkerKinds {
  #file: string;
  #write: Write;
  #entries: Entry[];
  #now: () => number;

  private constructor(file: string, entries: Entry[], write: Write, now: () => number) {
    this.#file = file;
    this.#entries = entries;
    this.#write = write;
    this.#now = now;
  }

  /** The store in `file`; a file that is missing or unreadable is an empty store, with `problem` told why. */
  static async load(file: string, o: { write?: Write; now?: () => number; problem?: (message: string) => void } = {}): Promise<WorkerKinds> {
    let entries: Entry[] = [];
    try {
      const raw: unknown = JSON.parse(await readFile(file, 'utf8'));
      if (!Array.isArray(raw)) throw new Error('not a list');
      entries = raw.map(toEntry).filter((e): e is Entry => e !== null);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') o.problem?.(`Could not read ${file}: ${err instanceof Error ? err.message : String(err)}. Resumed workers fall back to their transcripts.`);
    }
    return new WorkerKinds(file, entries, o.write ?? writeAtomically, o.now ?? Date.now);
  }

  /**
   * Keeps the kind of a session just started, with what its start found in its repo for a worker (`start`). In memory
   * at once; the file follows.
   */
  async record(id: string, kind: WorkerKind, start?: StartRepo): Promise<void> {
    if (!ID.test(id)) return;
    const origin = start?.origin ? { originAtStart: { fetch: [...start.origin.fetch], push: [...start.origin.push] } } : {};
    const found = start && kind !== 'none' ? { repoAtStart: start.common, branchesAtStart: [...start.branches], ...origin } : {};
    this.#entries = [{ id, sessionId: null, kind, at: this.#now(), ...found }, ...this.#entries.filter((e) => e.id !== id)].slice(0, MAX_KINDS);
    await this.#save();
  }

  /**
   * The kind of a session about to be resumed: by its conversation, else by the short id it was started
   * under (the conversation is then joined to that entry). Null when Bulbboard did not start it, or
   * started it before kinds were kept.
   */
  async kindOf(session: { id: string | null; sessionId: string }): Promise<WorkerKind | null> {
    const byConversation = this.#entries.find((e) => e.sessionId === session.sessionId);
    if (byConversation) return byConversation.kind;
    const byId = session.id ? this.#entries.find((e) => e.id === session.id && e.sessionId === null) : undefined;
    if (!byId) return null;
    if (ID.test(session.sessionId)) {
      byId.sessionId = session.sessionId;
      await this.#save();
    }
    return byId.kind;
  }

  /**
   * A resume (a wake, a queued wake, a model switch, a restart) starts the conversation under a new short id and a new
   * conversation id, so the entry of the session it continues has to follow: the new id gets a copy of its kind, own
   * branch, common git folder and start record, or the guard finds no branch of its own for the woken worker
   * (src/refGuard.ts). The old entry stays: the stopped session may be woken again. Nothing when Bulbboard did not start
   * `from`, or when `id` has an entry already. True when it was kept now.
   */
  async carry(from: { id: string | null; sessionId: string }, id: string): Promise<boolean> {
    if (!ID.test(id) || this.#entries.some((e) => e.id === id)) return false;
    const entry = this.#entries.find((e) => e.sessionId === from.sessionId) ?? (from.id ? this.#entries.find((e) => e.id === from.id && e.sessionId === null) : undefined);
    if (!entry) return false;
    const branches = entry.branchesAtStart ? { branchesAtStart: [...entry.branchesAtStart] } : {};
    const { id: _id, sessionId: _sessionId, at: _at, branchesAtStart: _branches, ...kept } = entry;
    this.#entries = [{ ...kept, ...branches, id, sessionId: null, at: this.#now() }, ...this.#entries].slice(0, MAX_KINDS);
    await this.#save();
    return true;
  }

  /**
   * The kind of a running session, as kindOf finds it, but read only: `bulbboard sync-main` reads the file
   * beside the server, which owns it, so it never writes the join.
   */
  kindNow(session: { id: string | null; sessionId: string }): WorkerKind | null {
    const byConversation = this.#entries.find((e) => e.sessionId === session.sessionId);
    if (byConversation) return byConversation.kind;
    return (session.id ? this.#entries.find((e) => e.id === session.id && e.sessionId === null)?.kind : undefined) ?? null;
  }

  /** What origin named when the running session started, as kindNow finds it, read only (`bulbboard push-branch`); null when not kept. */
  originNow(session: { id: string | null; sessionId: string }): OriginRepos | null {
    const origin = this.#entryNow(session)?.originAtStart;
    return origin ? { fetch: [...origin.fetch], push: [...origin.push] } : null;
  }

  #entryNow(session: { id: string | null; sessionId: string }): Entry | undefined {
    return this.#entries.find((e) => e.sessionId === session.sessionId) ?? (session.id ? this.#entries.find((e) => e.id === session.id && e.sessionId === null) : undefined);
  }

  /**
   * Keeps the branch of the linked worktree a worker works in as its own, the first time the server sees it there: never
   * the default branch, main or master, never a branch its repo had when the worker started (or a branch of another
   * repo than the one it started in), and never changed later. A session Bulbboard did not start as a worker is left
   * alone. True when it was kept now.
   */
  async pinBranch(
    session: { id: string | null; sessionId: string },
    tree: { branch: string; common: string },
    defaultBranch: string | null,
    /** The repo's local branches now (localBranches in src/gitTree.ts), read only when a pin may be kept. */
    branchesNow: () => readonly string[] = () => [],
  ): Promise<boolean> {
    // Without case, as git finds refs on a Mac (sameBranch): `Main` would be read as main once main is packed. And only a
    // plain ASCII name, which no file system folds another way, and none that another branch of the repo, or another
    // worker's own, matches but for case.
    if (!plainBranch(tree.branch)) return false;
    if (['main', 'master', ...(defaultBranch ? [defaultBranch] : [])].some((b) => sameBranch(tree.branch, b))) return false;
    const entry = this.#entries.find((e) => e.sessionId === session.sessionId) ?? (session.id ? this.#entries.find((e) => e.id === session.id && e.sessionId === null) : undefined);
    if (!entry || entry.kind === 'none' || entry.branch !== undefined) return false;
    if (this.#entries.some((e) => e !== entry && e.common === tree.common && e.branch !== undefined && sameBranch(e.branch, tree.branch))) return false;
    // Only an entry whose start recorded its repo: a branch of that repo it did not have then.
    if (entry.repoAtStart === undefined || entry.repoAtStart !== tree.common || entry.branchesAtStart!.some((b) => sameBranch(b, tree.branch))) return false;
    if (branchesNow().some((b) => b !== tree.branch && sameBranch(b, tree.branch))) return false;
    entry.branch = tree.branch;
    entry.common = tree.common;
    await this.#save();
    return true;
  }

  async #save(): Promise<void> {
    await this.#write(this.#file, `${JSON.stringify(this.#entries, null, 1)}\n`);
  }
}
